/**
 * Phase 0 (T0.3): the frontend knows which server it is connected to.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeBackend } from "../components/shell/backendInfo";
import { SandboxBadge } from "../components/shell/SandboxBadge";

describe("describeBackend", () => {
  it("shows nothing for a normal or unknown server", () => {
    expect(describeBackend(null)).toBeNull();
    expect(describeBackend({ success: true })).toBeNull();
    expect(describeBackend({ success: true, sandbox: false, port: 3001 })).toBeNull();
  });

  it("names the sandbox and its port", () => {
    expect(describeBackend({ success: true, sandbox: true, port: 3101 })).toBe("SANDBOX :3101");
    expect(describeBackend({ success: true, sandbox: true })).toBe("SANDBOX");
  });
});

describe("SandboxBadge", () => {
  it("renders only for a sandbox server", () => {
    expect(renderToStaticMarkup(createElement(SandboxBadge, { info: null }))).toBe("");
    expect(renderToStaticMarkup(createElement(SandboxBadge, { info: { success: true, sandbox: false } }))).toBe("");
    const html = renderToStaticMarkup(
      createElement(SandboxBadge, { info: { success: true, sandbox: true, port: 3101 } })
    );
    expect(html).toContain("SANDBOX :3101");
    expect(html).toContain('role="status"');
    expect(html).toContain("sandbox-badge");
  });
});

describe("API URL configuration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("defaults to the real server's address", async () => {
    vi.resetModules();
    const api = await import("../services/api");
    expect(api.API_URL).toBe("http://localhost:3001");
  });

  it("uses VITE_API_URL when it is set", async () => {
    vi.stubEnv("VITE_API_URL", "http://localhost:3101");
    vi.resetModules();
    const api = await import("../services/api");
    expect(api.API_URL).toBe("http://localhost:3101");
  });

  it("ignores a blank VITE_API_URL", async () => {
    vi.stubEnv("VITE_API_URL", "   ");
    vi.resetModules();
    const api = await import("../services/api");
    expect(api.API_URL).toBe("http://localhost:3001");
  });

  it("asks the configured server for its health", async () => {
    vi.stubEnv("VITE_API_URL", "http://localhost:3101");
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, sandbox: true, dataRoot: "sandbox", port: 3101 }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
    const api = await import("../services/api");
    const info = await api.checkBackendHealth();
    expect(fetchMock).toHaveBeenCalledWith("http://localhost:3101/api/health");
    expect(describeBackend(info)).toBe("SANDBOX :3101");
  });
});
