
import dotenv from "dotenv";
dotenv.config({ path: "../../.env" });

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const connectionString = process.env.APPLICATION_DATABASE_URL;

if (!connectionString) {
  throw new Error("APPLICATION_DATABASE_URL must be set");
}

const pool = new Pool({ connectionString });

export const db = drizzle(pool);
export { pool };
