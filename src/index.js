// Must be the first import: some modules (database, errorLog) read
// process.env at load time, so .env has to be loaded before them.
import "dotenv/config";
import express from "express";
import { initScheduler } from "./scheduler.js";
import { runSync, getSyncStatus, SyncInProgressError } from "./controller.js";
import { validateEnv } from "./env.js";

const { errors: envErrors, warnings: envWarnings } = validateEnv();
for (const w of envWarnings) console.warn(`⚠ Config: ${w}`);
if (envErrors.length > 0) {
  for (const e of envErrors) console.error(`✗ Config: ${e}`);
  console.error("Invalid configuration: service not started. See .env.example.");
  process.exit(1);
}

// 'false' (case-insensitive) disables scheduler and API (one-shot mode).
const schedulerEnabled = (process.env.SCHEDULER_ENABLED ?? "true").toString().toLowerCase() !== "false";

if (!schedulerEnabled) {
  console.log("SCHEDULER_ENABLED=false: running a single sync, no API and no scheduler.");
  (async () => {
    try {
      const result = await runSync();
      console.log("One-shot sync completed. Results:", result);
      // Explicit exit: no server is running.
      process.exit(0);
    } catch (err) {
      console.error("One-shot sync failed:", err);
      process.exit(1);
    }
  })();

} else {
  const app = express();

  // Health check
  app.get("/health", (req, res) => {
    res.json({ status: "ok", sync: getSyncStatus() });
  });

  // Manual sync (?force=true: PATCH even products whose Leap data did not change)
  app.post("/sync", async (req, res) => {
    try {
      const result = await runSync({ force: req.query.force === "true" });
      res.json({ synced: result });
    } catch (e) {
      if (e instanceof SyncInProgressError) {
        return res.status(409).json({ error: e.message, startedAt: e.startedAt });
      }
      console.error("Sync error:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // Start the scheduler
  initScheduler();

  // /sync has no authentication: listen on localhost only unless configured otherwise
  const port = process.env.CONTROL_API_PORT || 3000;
  const host = process.env.CONTROL_API_HOST || "127.0.0.1";
  app.listen(port, host, () => {
    console.log(`Market sync running on http://${host}:${port}`);
  });
}
