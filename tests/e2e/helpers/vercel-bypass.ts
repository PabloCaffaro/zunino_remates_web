import { access, mkdir, open, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { APIRequestContext } from "@playwright/test";

class SafeSetupError extends Error {}

function safeError(error: unknown, phase: string): SafeSetupError {
  if (error instanceof SafeSetupError) return error;
  // Inspect only for classification. Never forward the original exception or its cause.
  let detail = "";
  try {
    detail = String(error);
  } catch {
    // A malformed error object must not bypass redaction.
  }
  const kind = /\b(?:ENOTFOUND|EAI_AGAIN)\b/i.test(detail)
    ? "DNS"
    : /\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|TimeoutError|timed out|timeout)\b/i.test(detail)
      ? "timeout"
      : /\bECONNREFUSED\b/i.test(detail)
        ? "conexión rechazada"
        : "error de red o preparación";
  return new SafeSetupError(`No se pudo completar ${phase}: ${kind}.`);
}

export async function prepareVercelBypass(options: {
  previewURL: URL;
  allowedOrigin: string;
  secret: string;
  statePath: string;
  newContext: (options: { baseURL: string }) => Promise<APIRequestContext>;
}): Promise<() => Promise<void>> {
  const { previewURL, allowedOrigin, secret, statePath, newContext } = options;
  let http: APIRequestContext | undefined;
  let ownsState = false;
  let failure: SafeSetupError | undefined;

  try {
    if (
      previewURL.protocol !== "https:" ||
      previewURL.username ||
      previewURL.password ||
      previewURL.origin !== allowedOrigin
    ) {
      throw new SafeSetupError("El origen del Preview no está autorizado para recibir el bypass.");
    }
    try {
      await access(statePath);
      throw new SafeSetupError("Ya existe un estado de autenticación; se preservó sin reutilizarlo.");
    } catch (error) {
      if (error instanceof SafeSetupError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    http = await newContext({ baseURL: previewURL.origin });
    const cookieResponse = await http.get(previewURL.toString(), {
      headers: {
        "x-vercel-protection-bypass": secret,
        "x-vercel-set-bypass-cookie": "true",
      },
      maxRedirects: 0,
    });
    if (cookieResponse.status() < 200 || cookieResponse.status() >= 400) {
      throw new SafeSetupError(`Vercel rechazó la preparación del bypass (HTTP ${cookieResponse.status()}).`);
    }

    const accessResponse = await http.get(previewURL.toString());
    let sameOrigin = false;
    try {
      sameOrigin = new URL(accessResponse.url()).origin === previewURL.origin;
    } catch {
      // The response URL is untrusted and must not be included in the error.
    }
    if (!accessResponse.ok() || !sameOrigin) {
      throw new SafeSetupError(`El Preview no quedó accesible con la cookie (HTTP ${accessResponse.status()}).`);
    }

    const state = await http.storageState();
    if (!state.cookies.some((cookie) =>
      cookie.name === "_vercel_jwt" || cookie.name === "__vercel_protection_bypass"
    )) {
      throw new SafeSetupError("Vercel no devolvió una cookie de bypass reconocible.");
    }

    await mkdir(dirname(statePath), { recursive: true });
    const file = await open(statePath, "wx", 0o600);
    ownsState = true;
    try {
      await file.writeFile(JSON.stringify(state));
    } finally {
      await file.close();
    }
  } catch (error) {
    failure = safeError(error, "la preparación del bypass");
  } finally {
    if (http) {
      try {
        await http.dispose();
      } catch (error) {
        failure ??= safeError(error, "el cierre de la conexión");
      }
    }
    if (failure && ownsState) {
      try {
        await rm(statePath, { force: true });
      } catch {
        failure = new SafeSetupError("Falló la preparación y no se pudo limpiar el estado temporal de autenticación.");
      }
    }
  }

  if (failure) throw failure;
  return async () => {
    try {
      await rm(statePath, { force: true });
    } catch (error) {
      throw safeError(error, "la limpieza del estado temporal");
    }
  };
}
