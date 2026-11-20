import type { SqlClient, SqlPool } from "./tenant-transaction.ts";

// Server-only contract. A route may construct this value ONLY after it has
// verified a Better Auth session with the official server adapter; a shape
// check is not proof of a signed cookie. Production routes remain 503 until
// that adapter and its session/organization membership tests are integrated.
export interface BetterAuthIdentity {
  source: "better-auth";
  authenticated: true;
  authUserId: string;
  tenantId: string;
}

export type TenantRole = "owner" | "admin" | "reviewer" | "viewer";
export interface TenantScope {
  tenantId: string;
  authUserId: string;
  role: TenantRole;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROLES = new Set<TenantRole>(["owner", "admin", "reviewer", "viewer"]);

export function assertBetterAuthIdentity(value: unknown): asserts value is BetterAuthIdentity {
  const valueLike = value as Partial<BetterAuthIdentity> | null;
  if (
    !valueLike ||
    valueLike.authenticated !== true ||
    valueLike.source !== "better-auth" ||
    typeof valueLike.authUserId !== "string" ||
    valueLike.authUserId.length < 1 ||
    valueLike.authUserId.length > 512 ||
    typeof valueLike.tenantId !== "string" ||
    !UUID.test(valueLike.tenantId)
  ) {
    throw new Error("verified_better_auth_session_required");
  }
}

interface QueryRows<T> {
  rows: T[];
}

/**
 * A transaction-local tenant setting plus a PostgreSQL membership lookup.
 * Every caller must first authenticate the request with Better Auth.
 * Membership authority comes from PostgreSQL, NOT a browser role or tenant ID.
 */
export async function withBetterAuthTenantTransaction<T>(
  pool: SqlPool,
  verifiedSession: unknown,
  operation: (client: SqlClient, scope: TenantScope) => Promise<T>,
): Promise<T> {
  assertBetterAuthIdentity(verifiedSession);
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [verifiedSession.tenantId]);
    const membership = (await client.query(
      "SELECT role FROM tenant_auth_members WHERE tenant_id = $1 AND auth_user_id = $2",
      [verifiedSession.tenantId, verifiedSession.authUserId],
    )) as QueryRows<{ role: TenantRole }>;
    const role = membership.rows[0]?.role;
    if (!role || !ROLES.has(role)) throw new Error("tenant_membership_required");
    const result = await operation(client, {
      tenantId: verifiedSession.tenantId,
      authUserId: verifiedSession.authUserId,
      role,
    });
    await client.query("COMMIT");
    inTransaction = false;
    return result;
  } catch (error) {
    if (inTransaction) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* preserve original failure */
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

export function requireTenantRole(scope: TenantScope, allowed: readonly TenantRole[]): void {
  if (!allowed.includes(scope.role)) throw new Error("tenant_role_forbidden");
}
