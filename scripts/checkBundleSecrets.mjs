// Fails (exit 1) if the built bundle in `dist` contains the string
// `GEMINI_API_KEY` or the key value from server/.env. The key value is never
// printed. Skips (exit 0) when `dist` is absent; the value check is skipped
// when server/.env or the key is absent.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(root, "dist");
const envFile = path.join(root, "server", ".env");

function readKeyValue() {
  if (!existsSync(envFile)) return null;
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?GEMINI_API_KEY\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[1];
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    return v.length > 0 ? v : null;
  }
  return null;
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

if (!existsSync(distDir)) {
  console.log("check:bundle skipped: dist not found.");
  process.exit(0);
}

const keyValue = readKeyValue();
let failed = false;

for (const file of walk(distDir)) {
  const content = readFileSync(file).toString("latin1");
  const rel = path.relative(root, file);
  if (content.includes("GEMINI_API_KEY")) {
    console.error(`LEAK: "GEMINI_API_KEY" found in ${rel}`);
    failed = true;
  }
  if (keyValue && content.includes(keyValue)) {
    console.error(`LEAK: API key value found in ${rel}`);
    failed = true;
  }
}

if (failed) process.exit(1);
console.log(
  keyValue
    ? "check:bundle passed."
    : "check:bundle passed (key value check skipped: no key in server/.env).",
);
