import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { withBetterAuthTenantTransaction } from "../src/better-auth-tenant.ts";
import {
  createIntakeRequest,
  renewIntakeRequestLink,
  reviewIntakeItem,
  revokeIntakeRequest,
} from "../src/intake-postgres.ts";

const identity = {
  source: "better-auth" as const,
  authenticated: true as const,
  authUserId: "auth-user-one",
  tenantId: "0edfb9fc-b33d-4b18-a25b-2bc079de6528",
};
const requestId = "2c103570-bf19-4dc8-901e-fc21dfdd5220";

function fake(role: string | null, options?: { conflict?: boolean }) {
  const calls: Array<{ sql: string; args?: unknown[] }> = [];
  let releases = 0;
  const pool = {
    async connect() {
      return {
        async query(sql: string, args?: unknown[]) {
          calls.push({ sql, args });
          if (sql.includes("FROM tenant_auth_members")) return { rows: role ? [{ role }] : [] };
          if (sql.includes("INSERT INTO intake_requests")) return { rows: [{ id: requestId }] };
          if (sql.includes("UPDATE intake_items") || sql.includes("UPDATE intake_requests"))
            return { rows: options?.conflict ? [] : [{ id: requestId }] };
          return { rows: [] };
        },
        release() {
          releases++;
        },
      };
    },
  };
  return {
    pool,
    calls,
    get releases() {
      return releases;
    },
  };
}

test("Better Auth tenant transaction requires explicit server-origin session shape", async () => {
  const f = fake("admin");
  await assert.rejects(
    withBetterAuthTenantTransaction(f.pool, { ...identity, source: "browser" }, async () => 1),
    /verified_better_auth_session_required/,
  );
  await assert.rejects(
    withBetterAuthTenantTransaction(f.pool, { ...identity, tenantId: "not-uuid" }, async () => 1),
    /verified_better_auth_session_required/,
  );
  assert.equal(f.calls.length, 0);
});

test("tenant membership is read under transaction-local RLS and commits", async () => {
  const f = fake("admin");
  const out = await withBetterAuthTenantTransaction(f.pool, identity, async (tx, scope) => {
    assert.equal(scope.role, "admin");
    assert.equal(scope.authUserId, identity.authUserId);
    return createIntakeRequest(tx, scope, {
      title: "Brand intake",
      clientLabel: "Controlled client",
      items: [{ label: "Brief", kind: "text" }],
      linkLifetimeDays: 7,
    });
  });
  assert.equal(out.id, requestId);
  assert.ok(out.token.length >= 40);
  assert.equal(f.calls[0]?.sql, "BEGIN");
  assert.ok(f.calls[1]?.sql.includes("set_config('app.tenant_id'"));
  assert.deepEqual(f.calls[1]?.args, [identity.tenantId]);
  assert.deepEqual(f.calls[2]?.args, [identity.tenantId, identity.authUserId]);
  const insert = f.calls.find((entry) => entry.sql.includes("INSERT INTO intake_requests"));
  assert.ok(insert);
  assert.ok(Buffer.isBuffer(insert.args?.[2]));
  assert.notEqual(insert.args?.[2], out.token);
  assert.equal(f.calls.at(-1)?.sql, "COMMIT");
  assert.equal(f.releases, 1);
});

test("owner rotates an intake capability and the database stores only its new hash", async () => {
  const f = fake("owner");
  const original = await withBetterAuthTenantTransaction(f.pool, identity, (tx, scope) =>
    createIntakeRequest(tx, scope, {
      title: "Brand intake",
      clientLabel: "Test client",
      items: [{ label: "Asset", kind: "text" }],
      linkLifetimeDays: 7,
    }),
  );
  const rotated = await withBetterAuthTenantTransaction(f.pool, identity, (tx, scope) =>
    renewIntakeRequestLink(tx, scope, requestId, 14),
  );
  assert.equal(rotated.id, original.id);
  assert.notEqual(rotated.token, original.token);
  const change = f.calls.find((entry) => entry.sql.includes("SET link_sha256 = $1"));
  assert.ok(change);
  assert.ok(change.sql.includes("link_revoked_at IS NULL"));
  assert.ok(change.sql.includes("current_setting('app.tenant_id')"));
  assert.equal(Buffer.isBuffer(change.args?.[0]), true);
  assert.deepEqual(change.args?.[0], createHash("sha256").update(rotated.token).digest());
  assert.equal(change.args?.[2], requestId);
  assert.ok(f.calls.some((entry) => entry.sql.includes("'request.link_renewed'")));
});

test("viewer cannot renew a public capability or update its hash", async () => {
  const f = fake("viewer");
  await assert.rejects(
    withBetterAuthTenantTransaction(f.pool, identity, (tx, scope) =>
      renewIntakeRequestLink(tx, scope, requestId, 7),
    ),
    /tenant_role_forbidden/,
  );
  assert.ok(!f.calls.some((entry) => entry.sql.includes("SET link_sha256 = $1")));
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
});

test("link renewal never returns a token if the scoped request is missing or revoked", async () => {
  const f = fake("owner", { conflict: true });
  await assert.rejects(
    withBetterAuthTenantTransaction(f.pool, identity, (tx, scope) =>
      renewIntakeRequestLink(tx, scope, requestId, 7),
    ),
    /request_missing_or_revoked/,
  );
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
  assert.ok(!f.calls.some((entry) => entry.sql.includes("'request.link_renewed'")));
});

test("invalid link duration cannot modify an existing capability", async () => {
  const f = fake("owner");
  await assert.rejects(
    withBetterAuthTenantTransaction(f.pool, identity, (tx, scope) =>
      renewIntakeRequestLink(tx, scope, requestId, 31),
    ),
    /invalid_intake_request/,
  );
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
  assert.ok(!f.calls.some((entry) => entry.sql.includes("SET link_sha256 = $1")));
});

test("missing tenant membership denies every write and rolls back", async () => {
  const f = fake(null);
  await assert.rejects(
    withBetterAuthTenantTransaction(f.pool, identity, async () => 1),
    /tenant_membership_required/,
  );
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(f.releases, 1);
});

test("viewer cannot create or revoke intake requests", async () => {
  const f = fake("viewer");
  await assert.rejects(
    withBetterAuthTenantTransaction(f.pool, identity, (tx, scope) =>
      revokeIntakeRequest(tx, scope, requestId),
    ),
    /tenant_role_forbidden/,
  );
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
});

test("review uses tenant-scoped CAS and rolls back on competing decision", async () => {
  const f = fake("reviewer", { conflict: true });
  await assert.rejects(
    withBetterAuthTenantTransaction(f.pool, identity, (tx, scope) =>
      reviewIntakeItem(tx, scope, {
        requestId,
        itemId: "db7dd44e-5c06-4261-aa92-df87e7c6689d",
        revision: 1,
        decision: "rejected",
        reason: "Please update the asset",
      }),
    ),
    /review_conflict_or_missing/,
  );
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
  const update = f.calls.find((entry) => entry.sql.includes("UPDATE intake_items"));
  assert.ok(update?.sql.includes("current_setting('app.tenant_id')"));
  assert.ok(update?.sql.includes("state = 'submitted'"));
});

test("transactional intake events never persist the reusable bearer token", async () => {
  const f = fake("owner");
  const created = await withBetterAuthTenantTransaction(f.pool, identity, (tx, scope) =>
    createIntakeRequest(tx, scope, {
      title: "Client intake", clientLabel: "Client",
      items: [{ label: "Brief", kind: "text" }], linkLifetimeDays: 7,
    }),
  );
  const notification = f.calls.find(entry => entry.sql.includes("INSERT INTO delivery_outbox"));
  assert.ok(notification);
  assert.ok(notification.sql.includes("current_setting('app.tenant_id')"));
  assert.ok(notification.sql.includes("ON CONFLICT (tenant_id, idempotency_key) DO NOTHING"));
  assert.deepEqual(JSON.parse(String(notification.args?.[2])), { entityId: requestId });
  assert.ok(!JSON.stringify(notification.args).includes(created.token));
});
