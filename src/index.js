// Deve essere il primo import: alcuni moduli (database, errorLog) leggono
// process.env al caricamento, quindi il .env va caricato prima di loro.
import "dotenv/config";
import express from "express";
import { initScheduler } from "./scheduler.js";
import { runSync, getSyncStatus, SyncInProgressError } from "./controller.js";
import { validateEnv } from "./env.js";

const { errors: envErrors, warnings: envWarnings } = validateEnv();
for (const w of envWarnings) console.warn(`⚠ Config: ${w}`);
if (envErrors.length > 0) {
  for (const e of envErrors) console.error(`✗ Config: ${e}`);
  console.error("Configurazione non valida: servizio non avviato. Vedi .env.example.");
  process.exit(1);
}

// Interpretazione semplice della variabile: consideriamo 'false' (case-insensitive)
// come valore che disabilita scheduler e API (one-shot mode).
const schedulerEnabled = (process.env.SCHEDULER_ENABLED ?? "true").toString().toLowerCase() !== "false";

if (!schedulerEnabled) {
  console.log("SCHEDULER_ENABLED=false: eseguo sync una tantum e non avvio API né scheduler.");
  (async () => {
    try {
      const result = await runSync();
      console.log("Sync one-shot completata. Risultati:", result);
      // Exit esplicitamente perché non stiamo avviando un server.
      process.exit(0);
    } catch (err) {
      console.error("Sync one-shot fallita:", err);
      process.exit(1);
    }
  })();

} else {
  const app = express();

  // Health check
  app.get("/health", (req, res) => {
    res.json({ status: "ok", sync: getSyncStatus() });
  });

  // Sync manuale
  app.post("/sync", async (req, res) => {
    try {
      const result = await runSync();
      res.json({ synced: result });
    } catch (e) {
      if (e instanceof SyncInProgressError) {
        return res.status(409).json({ error: e.message, startedAt: e.startedAt });
      }
      console.error("Errore durante sync:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // Avvia scheduler
  initScheduler();

  const port = process.env.CONTROL_API_PORT || 3000;
  app.listen(port, () => {
    console.log(`Market sync running on port ${port}`);
  });
}
