#!/usr/bin/env node
/**
 * Read-only integrity check for a folder of documents (T0.8 helper). Run by the user only.
 *
 *   node scripts/verify-originals.mjs --dir <folder> --baseline <hashlist.json>
 *
 * Both arguments are required. There is no default path, so the script never
 * looks at any folder you did not name. It only reads: it opens files with the
 * read-only flag, writes nothing (not in the folder, not anywhere else) and
 * prints its report to the console. Do not run it while the app or a server
 * is using the folder.
 *
 * The baseline is a JSON array of { "Name", "Sha256", "Length" } entries, where Name is the
 * path relative to the folder with "/" separators. The procedure document shows how to
 * create it with PowerShell (Get-FileHash). Hashes are compared case-insensitively.
 *
 * Exit code 0: every file matches. 1: a difference was found (file names only are
 * reported, never contents). 2: bad arguments or an unreadable input.
 */
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export class UsageError extends Error {}

/** Parses `--dir X --baseline Y`. Both are required; unknown arguments are refused. */
export function parseArgs(argv) {
  const out = { dir: undefined, baseline: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dir" || arg === "--baseline") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value.`);
      out[arg.slice(2)] = value;
      i++;
    } else {
      throw new UsageError(`Unknown argument "${arg}".`);
    }
  }
  if (!out.dir || !out.baseline) {
    throw new UsageError("Both --dir <folder> and --baseline <hashlist.json> are required. There is no default folder.");
  }
  return { dir: path.resolve(out.dir), baseline: path.resolve(out.baseline) };
}

function listFiles(dir, prefix = "") {
  const names = [];
  for (const entry of readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) names.push(...listFiles(dir, rel));
    else if (entry.isFile()) names.push(rel);
  }
  return names;
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file, { flags: "r" })
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/** SHA-256 and size of every file under `dir`, sorted by name. Reads only. */
export async function hashDir(dir) {
  const names = listFiles(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const entries = [];
  for (const name of names) {
    const full = path.join(dir, ...name.split("/"));
    entries.push({ Name: name, Sha256: await sha256(full), Length: statSync(full).size });
  }
  return entries;
}

export function loadBaseline(file) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new UsageError(`Cannot read the baseline "${file}": ${error.message}`);
  }
  // PowerShell's ConvertTo-Json writes a single object (not an array) for one item.
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map((item, i) => {
    const name = item?.Name ?? item?.name;
    const hash = item?.Sha256 ?? item?.sha256 ?? item?.Hash ?? item?.hash;
    const length = item?.Length ?? item?.length;
    if (typeof name !== "string" || typeof hash !== "string" || !/^[0-9a-fA-F]{64}$/.test(hash)) {
      throw new UsageError(`Baseline entry ${i} needs a Name and a 64-character Sha256.`);
    }
    return { Name: name.replace(/\\/g, "/"), Sha256: hash.toLowerCase(), Length: typeof length === "number" ? length : undefined };
  });
}

/** Compares a baseline with the current state. Names are compared exactly (case-sensitive). */
export function compare(baseline, current) {
  const base = new Map(baseline.map((e) => [e.Name, e]));
  const now = new Map(current.map((e) => [e.Name, e]));
  const matched = [];
  const changed = [];
  const missing = [];
  const added = [];
  for (const [name, b] of base) {
    const c = now.get(name);
    if (!c) missing.push(name);
    else if (c.Sha256 !== b.Sha256 || (b.Length !== undefined && c.Length !== b.Length)) changed.push(name);
    else matched.push(name);
  }
  for (const name of now.keys()) if (!base.has(name)) added.push(name);
  const sort = (xs) => xs.sort();
  return {
    baselineCount: baseline.length,
    currentCount: current.length,
    matched: sort(matched),
    changed: sort(changed),
    missing: sort(missing),
    added: sort(added),
    ok: changed.length === 0 && missing.length === 0 && added.length === 0,
  };
}

export async function verify({ dir, baseline }) {
  let isDir = false;
  try {
    isDir = statSync(dir).isDirectory();
  } catch {
    // reported below
  }
  if (!isDir) throw new UsageError(`"${dir}" is not a folder.`);
  return compare(loadBaseline(baseline), await hashDir(dir));
}

export function formatReport(result) {
  const lines = [
    `Baseline files: ${result.baselineCount}`,
    `Files now:      ${result.currentCount}`,
    `Matching:       ${result.matched.length}`,
    `Changed:        ${result.changed.length}`,
    `Missing:        ${result.missing.length}`,
    `Not in baseline:${" " + result.added.length}`,
  ];
  for (const [label, names] of [["CHANGED", result.changed], ["MISSING", result.missing], ["NOT IN BASELINE", result.added]]) {
    for (const name of names) lines.push(`${label}: ${name}`);
  }
  lines.push(result.ok ? "RESULT: all files match the baseline." : "RESULT: MISMATCH. Stop. Do not restore anything automatically. Send the file names above.");
  return lines.join("\n");
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
    const result = await verify(args);
    console.log(formatReport(result));
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    console.error(error instanceof UsageError ? error.message : `Failed: ${error.message}`);
    if (error instanceof UsageError) console.error("Usage: node scripts/verify-originals.mjs --dir <folder> --baseline <hashlist.json>");
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
