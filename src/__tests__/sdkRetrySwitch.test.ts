/** GEMINI_SDK_RETRY switch: default unchanged when unset; "off" asks the SDK client for a single attempt. Fake values only. */
import { describe, it, expect } from "vitest";
import { isSdkRetryOff, sdkClientFactoryFor, type GeminiLike } from "../../server/src/services/aiProvider";
import { defaultProvider } from "../../server/src/gateway/index";

describe("GEMINI_SDK_RETRY switch", () => {
  it("recognises only 'off'", () => {
    for (const v of ["off", " OFF ", "Off"]) expect(isSdkRetryOff(v)).toBe(true);
    for (const v of [undefined, "", "on", "0", "false", "no"]) expect(isSdkRetryOff(v)).toBe(false);
  });

  it("returns no factory when unset or not off (SDK default behaviour unchanged)", () => {
    expect(sdkClientFactoryFor({})).toBeUndefined();
    expect(sdkClientFactoryFor({ GEMINI_SDK_RETRY: "on" })).toBeUndefined();
  });

  it("when off, creates the client with noRetry", async () => {
    const seen: Array<{ key: string; opts: unknown }> = [];
    const fake: GeminiLike = { models: { generateContent: async () => ({ text: "" }) } };
    const factory = sdkClientFactoryFor({ GEMINI_SDK_RETRY: "off" }, async (key, opts) => {
      seen.push({ key, opts });
      return fake;
    });
    expect(factory).toBeDefined();
    expect(await factory!("k")).toBe(fake);
    expect(seen).toEqual([{ key: "k", opts: { noRetry: true } }]);
  });

  it("defaultProvider builds with the switch set or unset", () => {
    expect(defaultProvider({ GEMINI_SDK_RETRY: "off" } as NodeJS.ProcessEnv)).toBeDefined();
    expect(defaultProvider({} as NodeJS.ProcessEnv)).toBeDefined();
  });
});
