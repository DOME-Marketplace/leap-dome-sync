import express from "express";
import dotenv from "dotenv";
import { initScheduler } from "./scheduler.js";
import { runSync, getSyncStatus, SyncInProgressError } from "./controller.js";

dotenv.config();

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
