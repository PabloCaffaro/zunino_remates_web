import { request, type FullConfig } from "@playwright/test";
import { DEFAULT_PREVIEW_URL, EXPECTED_PREVIEW_SHA, VERCEL_STORAGE_STATE } from "../../playwright.config";
import { prepareVercelBypass } from "./helpers/vercel-bypass";

export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL;
  const bypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

  if (typeof baseURL !== "string") {
    throw new Error("E2E_BASE_URL no está configurada.");
  }
  if (!bypassSecret) {
    throw new Error("Falta VERCEL_AUTOMATION_BYPASS_SECRET en .env.local.");
  }

  let previewURL: URL;
  try {
    previewURL = new URL(baseURL);
  } catch {
    throw new Error("E2E_BASE_URL debe ser una URL HTTPS válida sin credenciales.");
  }
  if (
    previewURL.protocol !== "https:" ||
    previewURL.username ||
    previewURL.password ||
    !previewURL.hostname.endsWith(".vercel.app")
  ) {
    throw new Error("E2E_BASE_URL debe ser una URL HTTPS de vercel.app sin credenciales.");
  }

  if (config.metadata.expectedPreviewSha !== EXPECTED_PREVIEW_SHA) {
    throw new Error("El SHA esperado no coincide con la configuración de esta campaña.");
  }
  // El encabezado secreto se envía solo al origen validado; el navegador usa la cookie.
  return prepareVercelBypass({
    previewURL,
    allowedOrigin: new URL(DEFAULT_PREVIEW_URL).origin,
    secret: bypassSecret,
    statePath: VERCEL_STORAGE_STATE,
    newContext: (options) => request.newContext(options),
  });
}
