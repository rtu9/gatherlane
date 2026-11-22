import type { SqlPool } from "./tenant-transaction.ts";
import { randomUUID } from "node:crypto";

type Rows<T> = { rows: T[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export interface TenantOwnerProvision {
  organizationId: string;
  authUserId: string;
  displayName: string;
}

/**
 * Operations-only tenant enrollment. The caller MUST verify the active
 * organization and owner user ID using Better Auth's trusted administration
 * interface before invoking this function. Neither an untrusted signup nor
 * an ordinary browser request may call this provisioning operation.
 *
 * Apply migrations 001..005 and use a separately permissioned provisioning
 * database role. An existing owner is never replaced silently.
 */
export async function provisionTenantOwner(
  pool: SqlPool,
  input: TenantOwnerProvision,
): Promise<{ created: boolean; organizationId: string }> {
  const { organizationId, authUserId, displayName } = input;
  if (typeof organizationId !== "string" ||
      !/^[A-Za-z0-9_:-]{1,512}$/.test(organizationId) ||
      typeof authUserId !== "string" ||
      authUserId.trim() !== authUserId ||
      authUserId.length < 1 || authUserId.length > 512 ||
      typeof displayName !== "string" ||
      displayName.trim() !== displayName ||
      displayName.length < 1 || displayName.length > 200)
    throw new Error("invalid_tenant_provisioning_input");

  const client = await pool.connect();
  let active = false;
  try {
    await client.query("BEGIN");
    active = true;
    // Serialize two simultaneous provisioning attempts for one organization.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      ["gatherlane-enroll:" + organizationId],
    );
    const mapped = await client.query(
      "SELECT tenant_id FROM auth_organization_map WHERE auth_org_id = $1 FOR UPDATE",
      [organizationId],
    ) as Rows<{ tenant_id: string }>;
    const tenantId = mapped.rows[0]?.tenant_id ||
      (UUID.test(organizationId) ? organizationId : randomUUID());
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    await client.query(
      `INSERT INTO tenants (id, name, display_name)
       VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING`,
      [tenantId, displayName],
    );
    await client.query(
      `INSERT INTO auth_organization_map(auth_org_id, tenant_id)
       VALUES($1,$2) ON CONFLICT(auth_org_id) DO NOTHING`,
      [organizationId, tenantId],
    );
    const confirmedMapping = await client.query(
      "SELECT tenant_id FROM auth_organization_map WHERE auth_org_id=$1",
      [organizationId],
    ) as Rows<{ tenant_id: string }>;
    if (confirmedMapping.rows[0]?.tenant_id !== tenantId)
      throw new Error("organization_mapping_conflict");

    const existing = await client.query(
      `SELECT auth_user_id FROM tenant_auth_members
       WHERE tenant_id = $1 AND role = 'owner' FOR UPDATE`,
      [tenantId],
    ) as Rows<{ auth_user_id: string }>;
    if (existing.rows.some(row => row.auth_user_id !== authUserId))
      throw new Error("tenant_owner_already_provisioned");

    const result = await client.query(
      `INSERT INTO tenant_auth_members (tenant_id, auth_user_id, role)
       VALUES ($1, $2, 'owner')
       ON CONFLICT (tenant_id, auth_user_id) DO NOTHING RETURNING auth_user_id`,
      [tenantId, authUserId],
    ) as Rows<{ auth_user_id: string }>;
    const created = result.rows.length === 1;
    // If an existing viewer/reviewer had this ID, never silently promote it.
    const role = await client.query(
      `SELECT role FROM tenant_auth_members
       WHERE tenant_id = $1 AND auth_user_id = $2`,
      [tenantId, authUserId],
    ) as Rows<{ role: string }>;
    if (role.rows[0]?.role !== "owner")
      throw new Error("tenant_role_conflict");

    if (created) {
      await client.query(
        `INSERT INTO audit_events
           (tenant_id, event_type, entity_type, entity_id, actor_auth_user_id, metadata)
         VALUES ($1, 'tenant.owner_provisioned', 'tenant', $1, $2, '{}'::jsonb)`,
        [tenantId, authUserId],
      );
    }
    await client.query("COMMIT");
    active = false;
    return { created, organizationId };
  } catch (error) {
    if (active) {
      try { await client.query("ROLLBACK"); }
      catch { /* preserve root cause */ }
    }
    throw error;
  } finally {
    client.release();
  }
}
