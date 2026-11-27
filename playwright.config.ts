import { defineConfig } from "@playwright/test";
import { loadEnvFile } from "node:process";
import { resolve } from "node:path";

loadEnvFile(resolve(process.cwd(), ".env.local"));

export const DEFAULT_PREVIEW_URL =
  "https://zunino-remates-qh0ns467q-pablocaffaros-projects.vercel.app/";
const DEFAULT_PREVIEW_SHA = "3e8e5d11271c251982a7a492f83b8307c257765d";
export const VERCEL_STORAGE_STATE = resolve(process.cwd(), ".playwright", "vercel-bypass.json");

const explicitURL = process.env.E2E_BASE_URL?.trim();
const explicitSHA = process.env.E2E_EXPECTED_PREVIEW_SHA?.trim();
if (Boolean(explicitURL) !== Boolean(explicitSHA)) {
  throw new Error("E2E_BASE_URL y E2E_EXPECTED_PREVIEW_SHA deben configurarse juntos.");
}
if (explicitSHA && !/^[0-9a-f]{40}$/i.test(explicitSHA)) {
  throw new Error("E2E_EXPECTED_PREVIEW_SHA debe ser un SHA Git completo.");
}
export const EXPECTED_PREVIEW_SHA = explicitSHA ?? DEFAULT_PREVIEW_SHA;
const baseURL = explicitURL ?? DEFAULT_PREVIEW_URL;

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "./test-results",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: "line",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  metadata: { expectedPreviewSha: EXPECTED_PREVIEW_SHA },
  use: {
    baseURL,
    browserName: "chromium",
    channel: "msedge",
    headless: true,
    storageState: VERCEL_STORAGE_STATE,
    screenshot: "off",
    trace: "off",
    video: "off",
  },
});
