import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/index.js";
import { seed } from "./seed.js";
import { DeliveryWorker } from "./services/delivery.js";

const config = loadConfig();
const db = openDatabase(config.databasePath);
// Hosts with ephemeral disks (e.g. Render's free plan) start with an empty database after every restart;
// SEED_ON_START recreates the demo account so a public demo link always has something to show.
if (config.seedOnStart) await seed(db, { publicUrl: config.publicUrl });
const app = await buildApp({ db, config, logger: config.env !== "test" });
const worker = config.workerEnabled ? new DeliveryWorker(db, config) : null;

await app.listen({ port: config.port, host: config.host });
worker?.start();
app.log.info(
  `Switchyard listening on ${config.publicUrl} (worker ${worker ? `in-process, concurrency ${config.workerConcurrency}` : "disabled"})`,
);

async function shutdown(signal: string) {
  app.log.info(`${signal} received, draining in-flight deliveries`);
  await worker?.stop();
  await app.close();
  db.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
