import { Pool } from "pg";
import type { SqlPool } from "./tenant-transaction.ts";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const TLS_PARAMETERS = new Set(["sslmode", "sslcert", "sslkey", "sslrootcert"]);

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
  for (const [name] of uri.searchParams) {
    if (!TLS_PARAMETERS.has(name) || uri.searchParams.getAll(name).length !== 1)
      throw new Error("unsupported_postgres_connection_parameter");
  }
  const tlsRequired = production || !LOOPBACK.has(uri.hostname.toLowerCase());
  // The application pool uses the Node root CA trust, never rejectUnauthorized:false.
  uri.search = "";
  return {
    connectionString: uri.toString(),
    ssl: tlsRequired ? { rejectUnauthorized: true } : false,
    max: 10, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000,
    statement_timeout: 15000, application_name: "gatherlane",
  };
}

let sharedPool: Pool | null = null;
export async function assertIntakeDatabaseRole(pool: SqlPool): Promise<void> {
  const client = await pool.connect();
  try {
    const result = await client.query(`
      SELECT NOT EXISTS (
        SELECT 1 FROM pg_roles
        WHERE (rolsuper OR rolbypassrls)
          AND (rolname IN (current_user, session_user) OR pg_has_role(oid, 'MEMBER'))
      ) AND row_security_active('public.intake_requests')
        AND row_security_active('public.intake_items')
        AND row_security_active('public.intake_submissions')
        AND row_security_active('public.tenant_auth_members')
        AND row_security_active('public.audit_events')
        AND row_security_active('public.delivery_outbox')
        AND row_security_active('public.private_retention_jobs') AS safe
    `) as { rows?: { safe?: boolean }[] };
    if (result.rows?.[0]?.safe !== true) throw new Error("unsafe_production_database_role");
  } finally {
    client.release();
  }
}

export function getProductionSqlPool(): SqlPool {
  if (sharedPool) return sharedPool;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("production_database_not_configured");
  sharedPool = new Pool(postgresRuntimeOptions(url, process.env.NODE_ENV === "production"));
  return sharedPool;
}
