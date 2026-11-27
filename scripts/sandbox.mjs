#!/usr/bin/env node
/**
 * Sandbox launcher for development and manual testing.
 *
 *   node scripts/sandbox.mjs seed   [--root DIR] [--reset]
 *   node scripts/sandbox.mjs server [--root DIR] [--port N]
 *   node scripts/sandbox.mjs web    [--port N] [--web-port N]
 *   node scripts/sandbox.mjs verify [--root DIR] [--port N] [--web-port N] [--require-web]
 *   node scripts/sandbox.mjs ids
 *
 * Everything here works on a separate data root (default <repo>/.sandbox/data)
 * and a separate port (default 3101). It never opens the real stored documents
 * in <repo>/server/data, and it refuses any root that is, or lies inside, that
 * directory. The refusal compares paths only, before any file-system call.
 *
 * `seed` writes copies of the hand-written fixtures in fixtures/sandbox/ with new
 * ids. It does not read any existing document.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PROTECTED_DIR = path.join(REPO_ROOT, "server", "data");
export const SANDBOX_BASE = path.join(REPO_ROOT, ".sandbox");
export const DEFAULT_ROOT = path.join(SANDBOX_BASE, "data");
export const FIXTURE_DIR = path.join(REPO_ROOT, "fixtures", "sandbox");
export const SERVER_PORT = 3101;
export const REAL_SERVER_PORT = 3001;
export const WEB_PORT = 5174;

/** The recovered documents that must never be touched. */
export const PROTECTED_IDS = [
  "e20774ad-f887-4638-afa8-dc248ba087ab",
  "0fc38654-6740-4f58-a6b1-22aa9bf09812",
];

const isWindows = process.platform === "win32";
const fold = (p) => (isWindows ? p.toLowerCase() : p);

export function isSameOrInside(candidate, parent) {
  const c = fold(path.resolve(candidate));
  const p = fold(path.resolve(parent));
  return c === p || c.startsWith(p + path.sep);
}

function realpathLoose(p) {
  const absolute = path.resolve(p);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    const parent = path.dirname(absolute);
    if ((error.code === "ENOENT" || error.code === "ENOTDIR") && parent !== absolute) {
      return path.join(realpathLoose(parent), path.basename(absolute));
    }
    return absolute;
  }
}

/** Throws unless root, root/documents and root/history are all safe to use. */
export function assertSafeRoot(root, protectedDir = PROTECTED_DIR) {
  const candidates = [root, path.join(root, "documents"), path.join(root, "history")];
  // 1. Lexical check: no file-system call is made for a protected path.
  for (const c of candidates) {
    if (isSameOrInside(c, protectedDir)) {
      throw new Error(`Refusing "${c}": it is inside the protected data directory.`);
    }
  }
  // 2. Links: resolve only paths that are not protected by name. The protected
  // directory is also taken in canonical form, built from its parent so that the
  // directory itself is never touched.
  const canonicalProtected = path.join(realpathLoose(path.dirname(path.resolve(protectedDir))), path.basename(protectedDir));
  for (const c of candidates) {
    const real = realpathLoose(c);
    if (isSameOrInside(real, protectedDir) || isSameOrInside(real, canonicalProtected)) {
      throw new Error(`Refusing "${c}": it resolves into the protected data directory.`);
    }
  }
  return path.resolve(root);
}

export function containsProtectedId(text) {
  const lower = text.toLowerCase();
  return PROTECTED_IDS.find((id) => lower.includes(id)) ?? null;
}

/** Builds the documents `seed` would write. Reads only the fixtures. */
export function buildSeedDocuments(fixtureDir = FIXTURE_DIR, now = new Date().toISOString()) {
  const names = readdirSync(fixtureDir).filter((n) => n.endsWith(".json")).sort();
  if (names.length === 0) throw new Error(`No fixtures found in ${fixtureDir}`);
  return names.map((name) => {
    const text = readFileSync(path.join(fixtureDir, name), "utf8");
    const hit = containsProtectedId(text);
    if (hit) throw new Error(`Fixture ${name} contains protected id ${hit}.`);
    const fixture = JSON.parse(text);
    let id = randomUUID();
    while (PROTECTED_IDS.includes(id)) id = randomUUID();
    const title = String(fixture.title ?? name);
    return {
      file: `${id}.json`,
      source: name,
      document: {
        ...fixture,
        id,
        title: title.startsWith("[Sandbox]") ? title : `[Sandbox] ${title}`,
        createdAt: now,
        updatedAt: now,
      },
    };
  });
}

function documentsDir(root) {
  return path.join(root, "documents");
}

function listJson(dir) {
  return existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".json")) : [];
}

export function seed(root, { reset = false, log = console.log } = {}) {
  assertSafeRoot(root);
  const dir = documentsDir(root);
  const existing = listJson(dir);
  if (existing.length > 0 && !reset) {
    log(`Sandbox already has ${existing.length} document(s) in ${dir}. Use --reset to rebuild it.`);
    return { written: [], skipped: true };
  }
  if (reset) {
    // Deleting is only allowed inside <repo>/.sandbox, and never a protected id.
    if (!isSameOrInside(root, SANDBOX_BASE) && !process.env.OMNI_ALLOW_RESET_OUTSIDE_SANDBOX) {
      throw new Error(`--reset is only allowed for a root inside ${SANDBOX_BASE}.`);
    }
    for (const name of existing) {
      if (PROTECTED_IDS.some((id) => name.toLowerCase().startsWith(id))) {
        throw new Error(`Refusing to delete ${name}: protected id.`);
      }
      rmSync(path.join(dir, name));
    }
  }
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const item of buildSeedDocuments()) {
    writeFileSync(path.join(dir, item.file), JSON.stringify(item.document, null, 2), { flag: "wx" });
    written.push(item);
    log(`  ${item.file}  <-  ${item.source}  ("${item.document.title}")`);
  }
  log(`Seeded ${written.length} document(s) into ${dir}`);
  return { written, skipped: false };
}

// ---------------------------------------------------------------------------
// verify
// ---------------------------------------------------------------------------

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

export async function verify({ root, port, webPort, requireWeb, log = console.log }) {
  const results = [];
  const add = (status, name, detail = "") => {
    results.push({ status, name, detail });
    log(`${status.padEnd(4)} ${name}${detail ? `  (${detail})` : ""}`);
  };

  try {
    assertSafeRoot(root);
    add("PASS", "data root is not the protected directory", root);
  } catch (error) {
    add("FAIL", "data root is not the protected directory", error.message);
    return { ok: false, results };
  }

  const docs = documentsDir(root);
  const bad = listJson(docs).filter((n) => PROTECTED_IDS.some((id) => n.toLowerCase().startsWith(id)));
  add(bad.length === 0 ? "PASS" : "FAIL", "no protected document id in the sandbox folder", bad.join(", "));

  if (port === REAL_SERVER_PORT) {
    add("FAIL", "sandbox port differs from the real server port", String(port));
  } else {
    add("PASS", "sandbox port differs from the real server port", String(port));
  }

  const base = `http://localhost:${port}`;
  try {
    const health = await getJson(`${base}/api/health`);
    add(health.success === true ? "PASS" : "FAIL", "server answers /api/health", base);
    add(health.sandbox === true ? "PASS" : "FAIL", "server reports sandbox mode", `sandbox=${health.sandbox}`);
    add(health.port === port ? "PASS" : "FAIL", "server reports the expected port", `port=${health.port}`);
    const list = await getJson(`${base}/api/documents`);
    const ids = (list.documents ?? []).map((d) => String(d.id).toLowerCase());
    const leaked = ids.filter((id) => PROTECTED_IDS.includes(id));
    add(leaked.length === 0 ? "PASS" : "FAIL", "server lists no protected document", `${ids.length} document(s)`);
  } catch (error) {
    add("FAIL", "sandbox server is reachable", `${base}: ${error.message}`);
  }

  // The dev server inlines VITE_API_URL into the module that reads it.
  const webBase = `http://localhost:${webPort}`;
  try {
    const response = await fetch(`${webBase}/src/services/api.ts`, { signal: AbortSignal.timeout(3000) });
    const code = await response.text();
    const expected = `http://localhost:${port}`;
    const escaped = expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const points = new RegExp(`"VITE_API_URL"\\s*:\\s*"${escaped}"`).test(code);
    add(points ? "PASS" : "FAIL", "frontend is configured for the sandbox server", `${webBase} -> ${expected}`);
  } catch {
    add(requireWeb ? "FAIL" : "SKIP", "frontend dev server not running", webBase);
  }

  return { ok: results.every((r) => r.status !== "FAIL"), results };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else positional.push(a);
  }
  return { flags, positional };
}

function toPort(value, fallback, name) {
  if (value === undefined || value === true) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`Invalid ${name}: ${value}`);
  return n;
}

function run(command, args, { cwd, env }) {
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code) => process.exit(code ?? 0));
  child.on("error", (error) => {
    console.error(error.message);
    process.exit(1);
  });
}

async function main(argv) {
  const { flags, positional } = parseArgs(argv);
  const command = positional[0];
  const root = path.resolve(typeof flags.root === "string" ? flags.root : (process.env.OMNI_SANDBOX_ROOT || DEFAULT_ROOT));
  const port = toPort(flags.port, SERVER_PORT, "--port");
  const webPort = toPort(flags["web-port"], WEB_PORT, "--web-port");

  switch (command) {
    case "ids":
      console.log(JSON.stringify(PROTECTED_IDS));
      return;
    case "seed":
      seed(root, { reset: flags.reset === true });
      return;
    case "server": {
      assertSafeRoot(root);
      if (port === REAL_SERVER_PORT) throw new Error(`Port ${REAL_SERVER_PORT} is the real server's port. Use another port.`);
      const tsx = path.join(REPO_ROOT, "server", "node_modules", "tsx", "dist", "cli.mjs");
      if (!existsSync(tsx)) throw new Error("Server dependencies are missing. Run npm install in the server folder.");
      console.log(`Sandbox server: port ${port}, data root ${root}`);
      run(process.execPath, [tsx, "src/index.ts"], {
        cwd: path.join(REPO_ROOT, "server"),
        env: { OMNI_SANDBOX: "1", OMNI_DATA_DIR: root, PORT: String(port) },
      });
      return;
    }
    case "web": {
      if (port === REAL_SERVER_PORT) throw new Error(`Port ${REAL_SERVER_PORT} is the real server's port. Use another port.`);
      const vite = path.join(REPO_ROOT, "node_modules", "vite", "bin", "vite.js");
      console.log(`Sandbox frontend: http://localhost:${webPort} -> API http://localhost:${port}`);
      run(process.execPath, [vite, "--port", String(webPort), "--strictPort"], {
        cwd: REPO_ROOT,
        env: { VITE_API_URL: `http://localhost:${port}` },
      });
      return;
    }
    case "verify": {
      const { ok } = await verify({ root, port, webPort, requireWeb: flags["require-web"] === true });
      // Set the code and let the event loop drain. Calling process.exit() while fetch
      // handles are closing crashes Node on Windows with a libuv assertion.
      process.exitCode = ok ? 0 : 1;
      return;
    }
    default:
      console.error("Usage: node scripts/sandbox.mjs <seed|server|web|verify|ids> [options]");
      process.exitCode = command ? 2 : 0;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`sandbox: ${error.message}`);
    process.exitCode = 1;
  });
}
