import { Pool } from "pg";
import type { SqlPool } from "./tenant-transaction.ts";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * Validate a PostgreSQL DSN without ever logging credentials.
 * Remote production connections must use authenticated TLS.
 */
export function postgresRuntimeOptions(databaseUrl: string, production = true) {
  let uri: URL;
  try { uri = new URL(databaseUrl); }
  catch { throw new Error("invalid_postgres_url"); }
  if (
    !["postgresql:", "postgres:"].includes(uri.protocol) ||
    !uri.hostname || !uri.username || !uri.password ||
    !uri.pathname || uri.pathname === "/" ||
    uri.hash
  ) throw new Error("invalid_postgres_url");
  if (production && LOOPBACK.has(uri.hostname.toLowerCase()))
    throw new Error("production_database_must_be_remote");
  const tlsRequired = production || !LOOPBACK.has(uri.hostname.toLowerCase());
  // The application pool uses the Node root CA trust, never rejectUnauthorized:false.
  const connection = new URL(uri.href);
  connection.searchParams.delete("sslmode");
  connection.searchParams.delete("sslcert");
  connection.searchParams.delete("sslkey");
  connection.searchParams.delete("sslrootcert");
  return {
    connectionString: connection.toString(),
    ssl: tlsRequired ? { rejectUnauthorized: true } : false,
    max: 10, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000,
    statement_timeout: 15000, application_name: "gatherlane",
  };
}

let sharedPool: Pool | null = null;
export function getProductionSqlPool(): SqlPool {
  if (sharedPool) return sharedPool;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("production_database_not_configured");
  sharedPool = new Pool(postgresRuntimeOptions(url, process.env.NODE_ENV === "production"));
  return sharedPool;
}
