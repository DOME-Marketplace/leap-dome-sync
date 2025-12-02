import cron from "node-cron";
import { runSync } from "./controller.js";

export function initScheduler() {
  const pattern = process.env.SCHEDULER_PATTERN || "*/10 * * * *";
  console.log(`Scheduler inizializzato. Avvio job cron con pattern: ${pattern}`);

  cron.schedule(pattern, async () => {
    console.log("\n⏱  Scheduler: avvio sync automatica...");
    try {
      await runSync();
    } catch (err) {
      console.error("Errore nello scheduler durante runSync:", err);
    }
  });
}
