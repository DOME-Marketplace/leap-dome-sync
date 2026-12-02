import cron from "node-cron";
import { runSync, SyncInProgressError } from "./controller.js";

export function initScheduler() {
  const pattern = process.env.SCHEDULER_PATTERN || "*/10 * * * *";
  console.log(`Scheduler initialized. Cron pattern: ${pattern}`);

  cron.schedule(pattern, async () => {
    console.log("\n⏱  Scheduler: starting automatic sync...");
    try {
      await runSync();
    } catch (err) {
      if (err instanceof SyncInProgressError) {
        console.log(`⏭  Scheduler: ${err.message}, cycle skipped.`);
        return;
      }
      console.error("Scheduler error during runSync:", err);
    }
  });
}
