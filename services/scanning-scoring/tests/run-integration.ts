import { spawn } from "node:child_process";
import { resolve } from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: resolve(__dirname, "../../../.env") });

const databaseUrl = process.env.SCANNING_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("SCANNING_DATABASE_URL is required to run integration tests.");
}

const localDatabaseUrl = new URL(databaseUrl);
if (["postgres", "postgresql"].includes(localDatabaseUrl.hostname)) {
  localDatabaseUrl.hostname = "127.0.0.1";
  localDatabaseUrl.port = process.env.POSTGRES_PORT ?? "5432";
}
process.env.SCANNING_DATABASE_URL = localDatabaseUrl.toString();

const brokerUrl = process.env.RABBITMQ_URL;
if (!brokerUrl) {
  throw new Error("RABBITMQ_URL is required to run integration tests.");
}
const localBrokerUrl = new URL(brokerUrl);
localBrokerUrl.hostname = "127.0.0.1";
localBrokerUrl.port = process.env.RABBITMQ_PORT ?? "5672";
process.env.RABBITMQ_URL = localBrokerUrl.toString();

process.env.MINIO_ENDPOINT = `http://127.0.0.1:${process.env.MINIO_PORT ?? "9000"}`;

const child = spawn(
  process.execPath,
  [
    "--import",
    "tsx",
    "--test",
    "--test-concurrency=1",
    resolve(__dirname, "scanning.integration.test.ts"),
    resolve(__dirname, "scoring.integration.test.ts"),
    resolve(__dirname, "worker.integration.test.ts"),
  ],
  {
    cwd: resolve(__dirname, ".."),
    env: process.env,
    stdio: "inherit",
  },
);

child.once("error", (error) => {
  console.error("Could not start integration test runner:", error);
  process.exitCode = 1;
});
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
