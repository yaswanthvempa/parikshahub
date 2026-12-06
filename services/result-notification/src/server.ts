import { app } from "./app";
import { pool } from "./db";

const port = Number(process.env.PORT ?? 3002);

const server = app.listen(port, () => {
  console.log(`Result & Normalization service listening on port ${port}`);
});

const shutdown = () => {
  server.close(() => {
    void pool.end();
  });
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
