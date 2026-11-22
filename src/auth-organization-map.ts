import type { SqlPool } from "./tenant-transaction.ts";

/** Read-only trusted organization-to-tenant lookup, before enabling RLS scope. */
export function createPostgresOrganizationResolver(pool: SqlPool) {
  return async function resolveTenantId(organizationId: string): Promise<string | null> {
    if (!/^[A-Za-z0-9_:-]{1,512}$/.test(organizationId)) return null;
    const client = await pool.connect();
    try {
      const result = await client.query(
        "SELECT tenant_id FROM auth_organization_map WHERE auth_org_id = $1",
        [organizationId],
      ) as { rows: Array<{ tenant_id: string }> };
      return result.rows[0]?.tenant_id ?? null;
    } finally {
      client.release();
    }
  };
}
