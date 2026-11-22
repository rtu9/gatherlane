import test from "node:test";
import assert from "node:assert/strict";
import { provisionTenantOwner } from "../src/tenant-provision.ts";

const org = "0edfb9fc-b33d-4b18-a25b-2bc079de6528";
function fake(options: { owner?: string; existingRole?: string; inserted?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  let mappedTenant: string | null = null;
  const pool = { async connect() { return {
    async query(sql: string, values?: unknown[]) {
      calls.push({ sql, values });
      if (sql.includes("INSERT INTO auth_organization_map")) {
        mappedTenant = String(values?.[1] ?? "");
        return { rows: [] };
      }
      if (sql.includes("SELECT tenant_id FROM auth_organization_map")) {
        return { rows: mappedTenant ? [{ tenant_id: mappedTenant }] : [] };
      }
      if (sql.includes("AND role = 'owner'"))
        return { rows: options.owner ? [{ auth_user_id: options.owner }] : [] };
      if (sql.includes("ON CONFLICT (tenant_id, auth_user_id) DO NOTHING"))
        return { rows: options.inserted === false ? [] : [{ auth_user_id: "owner-user" }] };
      if (sql.includes("SELECT role FROM tenant_auth_members"))
        return { rows: [{ role: options.existingRole || "owner" }] };
      return { rows: [] };
    }, release() {},
  }; } };
  return { pool, calls };
}

test("provisions tenant and Better Auth owner atomically, with audit", async () => {
  const f = fake();
  const out = await provisionTenantOwner(f.pool, {
    organizationId: org, authUserId: "owner-user", displayName: "Client Workspace",
  });
  assert.deepEqual(out, { created: true, organizationId: org });
  assert.ok(f.calls.some(c => c.sql.includes("pg_advisory_xact_lock")));
  assert.ok(f.calls.some(c => c.sql.includes("INSERT INTO audit_events")));
  assert.equal(f.calls.at(-2)?.sql.includes("INSERT INTO audit_events"), true);
  assert.equal(f.calls.at(-1)?.sql, "COMMIT");
});

test("existing different owner rejects and rolls back", async () => {
  const f = fake({ owner: "other-owner" });
  await assert.rejects(provisionTenantOwner(f.pool, {
    organizationId: org, authUserId: "owner-user", displayName: "Workspace",
  }), /tenant_owner_already_provisioned/);
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
});

test("existing viewer may not be silently promoted", async () => {
  const f = fake({ existingRole: "viewer", inserted: false });
  await assert.rejects(provisionTenantOwner(f.pool, {
    organizationId: org, authUserId: "owner-user", displayName: "Workspace",
  }), /tenant_role_conflict/);
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
});

test("already provisioned owner is idempotent without duplicate audit", async () => {
  const f = fake({ owner: "owner-user", existingRole: "owner", inserted: false });
  const result = await provisionTenantOwner(f.pool, {
    organizationId: org, authUserId: "owner-user", displayName: "Workspace",
  });
  assert.equal(result.created, false);
  assert.ok(!f.calls.some(c => c.sql.includes("INSERT INTO audit_events")));
  assert.equal(f.calls.at(-1)?.sql, "COMMIT");
});

test("invalid identity or tenant fails before database access", async () => {
  const f = fake();
  await assert.rejects(provisionTenantOwner(f.pool, {
    organizationId: "spoof", authUserId: "owner-user", displayName: "Workspace",
  }), /invalid_tenant_provisioning_input/);
  assert.equal(f.calls.length, 0);
});

test("opaque Better Auth IDs can use a separate internal tenant UUID", async () => {
  const f = fake();
  await provisionTenantOwner(f.pool, {
    organizationId: "org_nanoid_qwerty-123", authUserId: "owner-user",
    displayName: "External organization",
  });
  const insertion = f.calls.find(c => c.sql.includes("INSERT INTO auth_organization_map"));
  assert.ok(insertion);
  assert.equal(insertion.values?.[0], "org_nanoid_qwerty-123");
  assert.match(String(insertion.values?.[1]),
    /^[0-9a-f]{8}-[0-9a-f-]{27}$/i);
});
