import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { APIRequestContext } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareVercelBypass } from "../e2e/helpers/vercel-bypass";

const fakeSecret = "FAKE_BYPASS_SECRET_DO_NOT_LOG";
const fakeCookie = "FAKE_COOKIE_DO_NOT_LOG";
const previewURL = new URL("https://example.vercel.app/");
let testDir: string;
let statePath: string;

function context(options: {
  firstStatus?: number;
  failGet?: unknown;
  failDispose?: unknown;
  failStorage?: unknown;
} = {}) {
  let calls = 0;
  const http = {
    get: vi.fn(async (_url: string, requestOptions?: { headers?: Record<string, string> }) => {
      calls += 1;
      if (calls === 1) {
        expect(requestOptions?.headers?.["x-vercel-protection-bypass"]).toBe(fakeSecret);
      } else {
        expect(requestOptions?.headers).toBeUndefined();
      }
      if (options.failGet) throw options.failGet;
      const status = calls === 1 ? options.firstStatus ?? 200 : 200;
      return { status: () => status, ok: () => status === 200, url: () => previewURL.toString() };
    }),
    storageState: vi.fn(async () => {
      if (options.failStorage) throw options.failStorage;
      return { cookies: [{ name: "_vercel_jwt", value: fakeCookie }], origins: [] };
    }),
    dispose: vi.fn(async () => {
      if (options.failDispose) throw options.failDispose;
    }),
  };
  return http;
}

async function run(http: ReturnType<typeof context>) {
  return prepareVercelBypass({
    previewURL,
    allowedOrigin: previewURL.origin,
    secret: fakeSecret,
    statePath,
    newContext: async () => http as unknown as APIRequestContext,
  });
}

async function expectSafeFailure(http: ReturnType<typeof context>, expected: RegExp) {
  const stdout = vi.spyOn(process.stdout, "write");
  const stderr = vi.spyOn(process.stderr, "write");
  const log = vi.spyOn(console, "log");
  const errorLog = vi.spyOn(console, "error");
  try {
    let thrown: unknown;
    try {
      await run(http);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    const serialized = JSON.stringify({
      message: (thrown as Error).message,
      stack: (thrown as Error).stack,
      cause: (thrown as Error).cause,
    });
    expect(serialized).toMatch(expected);
    expect(serialized).not.toContain(fakeSecret);
    expect(serialized).not.toContain(fakeCookie);
    expect((thrown as Error).cause).toBeUndefined();
    for (const spy of [stdout, stderr, log, errorLog]) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(fakeSecret);
      expect(JSON.stringify(spy.mock.calls)).not.toContain(fakeCookie);
    }
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    log.mockRestore();
    errorLog.mockRestore();
  }
  await expect(readFile(statePath)).rejects.toMatchObject({ code: "ENOENT" });
}

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), "zunino-vercel-bypass-test-"));
  statePath = join(testDir, "vercel-bypass.json");
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
});

describe("Vercel bypass setup", () => {
  it("redacts ENOTFOUND with the auth header in the original error", async () => {
    await expectSafeFailure(context({ failGet: new Error(`ENOTFOUND x-vercel-protection-bypass: ${fakeSecret}`) }), /DNS/);
  });

  it("distinguishes timeout and connection refusal without leaking details", async () => {
    await expectSafeFailure(context({ failGet: new Error(`ETIMEDOUT token=${fakeSecret}`) }), /timeout/);
    await expectSafeFailure(context({ failGet: new Error(`ECONNREFUSED cookie=${fakeCookie}`) }), /conexión rechazada/);
  });

  it("reports an HTTP failure without forwarding headers", async () => {
    await expectSafeFailure(context({ firstStatus: 403 }), /HTTP 403/);
  });

  it("does not persist a state when cookie preparation fails", async () => {
    const http = context({ failStorage: new Error(`Invalid cookie ${fakeCookie} ${fakeSecret}`) });
    await expectSafeFailure(http, /preparación/);
    expect(http.dispose).toHaveBeenCalledOnce();
  });

  it("removes an owned state if closing the context fails", async () => {
    await expectSafeFailure(context({ failDispose: new Error(`dispose ${fakeSecret} ${fakeCookie}`) }), /cierre/);
  });

  it("writes only the generated cookie state and removes it after success", async () => {
    const http = context();
    const cleanup = await run(http);
    const saved = JSON.parse(await readFile(statePath, "utf8"));
    expect(saved.cookies[0].value).toBe(fakeCookie);
    expect(http.get).toHaveBeenCalledTimes(2);
    await cleanup();
    await expect(readFile(statePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves and does not reuse a preexisting state", async () => {
    await writeFile(statePath, "existing user data");
    const http = context();
    await expect(run(http)).rejects.toThrow(/se preservó sin reutilizarlo/);
    expect(http.get).not.toHaveBeenCalled();
    expect(await readFile(statePath, "utf8")).toBe("existing user data");
  });

  it("never sends the bypass to another Vercel origin", async () => {
    const http = context();
    await expect(prepareVercelBypass({
      previewURL: new URL("https://other.vercel.app/"),
      allowedOrigin: previewURL.origin,
      secret: fakeSecret,
      statePath,
      newContext: async () => http as unknown as APIRequestContext,
    })).rejects.toThrow(/no está autorizado/);
    expect(http.get).not.toHaveBeenCalled();
  });

  it("keeps a real Playwright JSON report and process output free of the fictitious secret", async () => {
    const reportsDir = resolve(process.cwd(), ".playwright");
    await mkdir(reportsDir, { recursive: true });
    const runDir = await mkdtemp(join(reportsDir, "redaction-test-"));
    try {
      const configPath = join(runDir, "playwright.config.ts");
      const setupPath = join(runDir, "global-setup.ts");
      const reportPath = join(runDir, "report.json");
      const fixturePath = join(runDir, "noop.spec.ts");
      await writeFile(setupPath, `
import { prepareVercelBypass } from "../../tests/e2e/helpers/vercel-bypass";
export default async function setup() {
  await prepareVercelBypass({
    previewURL: new URL("https://example.vercel.app/"),
    allowedOrigin: "https://example.vercel.app",
    secret: ${JSON.stringify(fakeSecret)},
    statePath: ${JSON.stringify(join(runDir, "state.json"))},
    newContext: async () => ({
      get: async () => { throw new Error("ENOTFOUND x-vercel-protection-bypass: ${fakeSecret}"); },
      dispose: async () => {},
    }),
  });
}
`);
      await writeFile(configPath, `
import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: ${JSON.stringify(runDir)},
  testMatch: "noop.spec.ts",
  globalSetup: ${JSON.stringify(setupPath)},
  reporter: [["line"], ["json", { outputFile: ${JSON.stringify(reportPath)} }]],
});
`);
      await writeFile(fixturePath, `import { test } from "@playwright/test"; test("offline fixture", () => {});`);

      const result = spawnSync(process.execPath, [
        resolve(process.cwd(), "node_modules", "@playwright", "test", "cli.js"),
        "test", "--config", configPath,
      ], { cwd: process.cwd(), encoding: "utf8", timeout: 20_000 });
      expect(result.status).toBe(1);
      const report = await readFile(reportPath, "utf8");
      const output = `${result.stdout}\n${result.stderr}\n${report}`;
      expect(output).toMatch(/DNS/);
      expect(output).not.toContain(fakeSecret);
      expect(output).not.toContain(fakeCookie);
      await expect(readFile(join(runDir, "state.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  });
});
