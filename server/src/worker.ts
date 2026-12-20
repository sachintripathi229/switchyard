// Standalone delivery worker. Run any number of these next to the API (with WORKER_ENABLED=false on the API)
// to scale delivery throughput independently: rows are claimed with leases, so workers never double-claim.
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/index.js";
import { DeliveryWorker } from "./services/delivery.js";

const config = loadConfig();
const db = openDatabase(config.databasePath);
const worker = new DeliveryWorker(db, config);
worker.start();
console.log(`[worker] started pid=${process.pid} concurrency=${config.workerConcurrency} db=${config.databasePath}`);

async function shutdown() {
  console.log("[worker] draining in-flight deliveries");
  await worker.stop();
  db.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
