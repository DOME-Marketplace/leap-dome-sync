import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const logDir = process.env.LOG_DIR
  ? path.resolve(process.env.LOG_DIR)
  : path.resolve(__dirname, "../../logs");
const logFile = path.join(logDir, "sync-errors.log");

const MAX_BODY_LENGTH = 2000;

/**
 * Appende un errore di sync (una riga JSON) al file di log dedicato.
 * Non include mai gli header della richiesta (contengono il token).
 */
export function logSyncError(step, err) {
  const responseBody = err?.response?.data;
  let body;
  if (responseBody !== undefined) {
    body = typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody);
    if (body.length > MAX_BODY_LENGTH) body = body.slice(0, MAX_BODY_LENGTH) + "…";
  }

  const entry = {
    timestamp: new Date().toISOString(),
    step,
    message: err?.message ?? String(err),
    code: err?.code,
    httpStatus: err?.response?.status,
    method: err?.config?.method?.toUpperCase(),
    url: err?.config?.url,
    responseBody: body
  };

  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(logFile, JSON.stringify(entry) + "\n", "utf-8");
  } catch (writeErr) {
    console.error(`✗ Impossibile scrivere su ${logFile}:`, writeErr.message);
  }
}
