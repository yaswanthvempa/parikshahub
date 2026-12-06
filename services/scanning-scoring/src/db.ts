import { resolve } from "node:path";
import dotenv from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

dotenv.config({ path: resolve(__dirname, "../../../.env") });

const connectionString = process.env.SCANNING_DATABASE_URL;

if (!connectionString) {
  throw new Error("SCANNING_DATABASE_URL must be set");
}

export const pool = new Pool({ connectionString });
export const db = drizzle(pool);
