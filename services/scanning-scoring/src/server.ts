import { app } from "./app";
import { pool } from "./db";
import {
  runOutboxPublisher,
  stopOutboxPublisher,
} from "./messaging/outbox-publisher";
import { ensureBucket } from "./storage/s3";

const port = Number(process.env.PORT ?? 3001);

async function start(): Promise<void> {
  await ensureBucket();
  const publisher = runOutboxPublisher();
  const server = app.listen(port, () => {
    console.log(`Scanning & Scoring service listening on port ${port}`);
  });

  const shutdown = () => {
    stopOutboxPublisher();
    server.close(() => {
      void publisher.finally(() => pool.end());
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

start().catch((error: unknown) => {
  console.error("Could not start Scanning & Scoring service:", error);
  process.exitCode = 1;
});
