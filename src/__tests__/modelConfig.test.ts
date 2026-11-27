// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ModelConfigError,
  QUALIFICATION_FILE_ENV,
  describeForOperatorLog,
  resolveModelConfig,
} from "../../server/src/gateway/modelConfig";
import { getChatModel } from "../../server/src/services/aiProvider";
import { MODEL } from "../../server/src/services/ai";

const DEFAULT = "default-model-x";
let dir: string;
let file: string;

function record(models: unknown): void {
  fs.writeFileSync(file, JSON.stringify({ models }));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "modelcfg-"));
  file = path.join(dir, "qualified.json");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.GEMINI_MODEL;
  delete process.env[QUALIFICATION_FILE_ENV];
});

describe("modelConfig", () => {
  it("resolves the default when GEMINI_MODEL is unset or blank", () => {
    expect(resolveModelConfig({ env: {}, defaultModel: DEFAULT })).toEqual({ model: DEFAULT, isDefault: true });
    expect(resolveModelConfig({ env: { GEMINI_MODEL: "  " }, defaultModel: DEFAULT }).model).toBe(DEFAULT);
  });

  it("refuses an unqualified override, with and without a record", () => {
    const env = { GEMINI_MODEL: "other-model-y", [QUALIFICATION_FILE_ENV]: file };
    expect(() => resolveModelConfig({ env: { GEMINI_MODEL: "other-model-y" }, defaultModel: DEFAULT })).toThrow(ModelConfigError);
    record([{ id: "other-model-y", date: "2026-01-01", result: "fail" }]);
    expect(() => resolveModelConfig({ env, defaultModel: DEFAULT })).toThrow(ModelConfigError);
    fs.writeFileSync(file, "not json");
    expect(() => resolveModelConfig({ env, defaultModel: DEFAULT })).toThrow(ModelConfigError);
  });

  it("accepts a qualified override", () => {
    record([{ id: "other-model-y", date: "2026-01-01", result: "pass" }]);
    const r = resolveModelConfig({ env: { GEMINI_MODEL: " other-model-y ", [QUALIFICATION_FILE_ENV]: file }, defaultModel: DEFAULT });
    expect(r).toEqual({ model: "other-model-y", isDefault: false });
  });

  it("never switches automatically: a refused model is never replaced by another", () => {
    record([{ id: "third-model-z", date: "2026-01-01", result: "pass" }]);
    expect(() =>
      resolveModelConfig({ env: { GEMINI_MODEL: "other-model-y", [QUALIFICATION_FILE_ENV]: file }, defaultModel: DEFAULT }),
    ).toThrow(ModelConfigError);
  });

  it("does not leak the model name in the refusal message", () => {
    try {
      resolveModelConfig({ env: { GEMINI_MODEL: "secret-model-q" }, defaultModel: DEFAULT });
      throw new Error("expected refusal");
    } catch (e) {
      expect((e as Error).message).not.toContain("secret-model-q");
      expect((e as Error).message).not.toContain(DEFAULT);
    }
  });

  it("the start-up log line is coarse and never names the model", () => {
    for (const isDefault of [true, false]) {
      const cfg = { model: "gemini-secret-id-9", isDefault };
      expect(describeForOperatorLog(cfg, { GEMINI_API_KEY: "k" })).toBe("AI: configured");
      expect(describeForOperatorLog(cfg, {})).toBe("AI: not configured");
      expect(describeForOperatorLog(cfg, {})).not.toMatch(/gemini|secret-id/i);
    }
  });

  it("server start-up source prints no model id to stdout or stderr", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../server/src/index.ts"), "utf8");
    const calls = src.match(/console\.(log|error|info|warn)\([\s\S]*?\);/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      // The one allowed call passes the config into the coarse formatter, which drops the model.
      const printed = c.replace(/describeForOperatorLog\(assertModelConfig\(\{[^}]*\}\)\)/, "describeForOperatorLog()");
      expect(printed).not.toMatch(/MODEL|\.model\b|GEMINI_MODEL/);
    }
    expect(src).toMatch(/describeForOperatorLog/);
  });

  it("getChatModel keeps the default and honours the record", async () => {
    expect(await getChatModel()).toBe(MODEL);
    process.env.GEMINI_MODEL = "other-model-y";
    await expect(getChatModel()).rejects.toThrow(ModelConfigError);
    record([{ id: "other-model-y", date: "2026-01-01", result: "pass" }]);
    process.env[QUALIFICATION_FILE_ENV] = file;
    expect(await getChatModel()).toBe("other-model-y");
  });
});
