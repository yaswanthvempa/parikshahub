import { resolve } from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: resolve(__dirname, "../../../.env") });

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const connectionString = process.env.ALLOCATION_DATABASE_URL;

if (!connectionString) {
  throw new Error("ALLOCATION_DATABASE_URL must be set");
}

export const pool = new Pool({ connectionString });
export const db = drizzle(pool);
