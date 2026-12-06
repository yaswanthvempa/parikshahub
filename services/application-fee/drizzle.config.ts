import { resolve } from "node:path";
import dotenv from "dotenv";
import { defineConfig } from "drizzle-kit";

dotenv.config({ path: resolve(__dirname, "../../.env") });

const databaseUrl = process.env.APPLICATION_DATABASE_URL;

if (!databaseUrl) {
  throw new Error("APPLICATION_DATABASE_URL must be set in the root .env file");
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: databaseUrl,
  },
});
