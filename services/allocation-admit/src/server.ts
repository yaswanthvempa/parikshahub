import { app } from "./app";
import { pool } from "./db";
import {
  runAllocationOutboxPublisher,
  stopAllocationOutboxPublisher,
} from "./messaging/outbox-publisher";

const port = Number(process.env.PORT ?? 3000);

const publisher = runAllocationOutboxPublisher();
const server = app.listen(port, () => {
  console.log(`Allocation service listening on port ${port}`);
});

const shutdown = () => {
  stopAllocationOutboxPublisher();
  server.close(() => {
    void publisher.finally(() => pool.end());
  });
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
