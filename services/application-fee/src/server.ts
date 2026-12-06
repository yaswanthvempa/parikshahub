import { app } from "./app";
import { pool } from "./db";
import {
  runApplicationOutboxPublisher,
  stopApplicationOutboxPublisher,
} from "./messaging/outbox-publisher";

const PORT = Number(process.env.PORT ?? 3004);

const publisher = runApplicationOutboxPublisher();
const server = app.listen(PORT, () => {
  console.log(`Application Fee Service running on port ${PORT}`);
});

const shutdown = () => {
  stopApplicationOutboxPublisher();
  server.close(() => {
    void publisher.finally(() => pool.end());
  });
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
