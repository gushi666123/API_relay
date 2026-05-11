import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { config } from "./config.js";

const { Pool } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));

export const pgPool = new Pool({
  connectionString: config.databaseUrl,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

export async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  const result = await pgPool.query(sql, params);
  return result.rows as T[];
}

export async function queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  const rows = await query<T>(sql, params);
  return rows[0];
}

export async function migratePostgres() {
  const schemaPath = resolve(__dirname, "../sql/postgres-schema.sql");
  const schema = readFileSync(schemaPath, "utf8");
  await pgPool.query(schema);
}

export async function checkPostgres() {
  await pgPool.query("SELECT 1");
}

export async function closePostgres() {
  await pgPool.end();
}
