import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createAdminIntakeHandler } from "../src/admin-intake-api.ts";
import type { BetterAuthIdentity } from "../src/better-auth-tenant.ts";

const tenantId = "0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const requestId = "2c103570-bf19-4dc8-901e-fc21dfdd5220";
const itemId = "6bff9d41-c5ae-4599-a481-48c46b67acb0";
const verified: BetterAuthIdentity = {
  authenticated: true, source: "better-auth",
  authUserId: "authorized-user", tenantId,
};
const base = "https://gatherlane.example.test";
const headers = { origin: base, "content-type": "application/json" };
function mock(role: string | null, options?: { deniedWrite?: boolean }) {
  const calls: Array<{ sql: string; args?: unknown[] }> = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string, args?: unknown[]) {
          calls.push({ sql, args });
          if (sql.includes("FROM tenant_auth_members"))
            return { rows: role ? [{ role }] : [] };
          if (sql.includes("FROM intake_requests") && sql.includes("ORDER BY"))
            return { rows: [{
              id: requestId, title: "Brand request", client_label: "Client",
              link_expires_at: new Date(Date.now() + 3600000), link_revoked_at: null,
              created_at: new Date(),
            }] };
          if (sql.includes("FROM intake_items") && sql.includes("ANY("))
            return { rows: [{
              id: itemId, request_id: requestId, label: "Brief", kind: "text",
              state: "submitted", rejection_reason: null, revision: 1,
            }] };
          if (sql.includes("INSERT INTO intake_requests")) return { rows: [{ id: requestId }] };
          if (sql.includes("UPDATE intake_requests") || sql.includes("UPDATE intake_items"))
            return { rows: options?.deniedWrite ? [] : [{ id: requestId }] };
          return { rows: [] };
        },
        release() {},
      };
    }
  };
  const verifySession = async (): Promise<BetterAuthIdentity | null> => verified;
  return { pool, calls, verifySession, handler: createAdminIntakeHandler(pool, verifySession) };
}
test("unverified request never touches PostgreSQL", async () => {
  const f = mock("owner");
  const anonymous = createAdminIntakeHandler(f.pool, async () => null);
  const response = await anonymous(new Request(base + "/api/admin/requests"));
  assert.equal(response.status, 401);
  assert.equal(f.calls.length, 0);
});
test("missing tenant membership denies dashboard and rolls back", async () => {
  const f = mock(null);
  const response = await f.handler(new Request(base + "/api/admin/requests"));
  assert.equal(response.status, 403);
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
});
test("authenticated dashboard is tenant scoped and cannot reveal capability tokens", async () => {
  const f = mock("viewer");
  const response = await f.handler(new Request(base + "/api/admin/requests"));
  assert.equal(response.status, 200);
  const payload = await response.json() as Record<string, unknown>;
  const serialized = JSON.stringify(payload);
  assert.ok(serialized.includes("Brand request"));
  assert.ok(!serialized.includes("link_sha256"));
  assert.ok(!serialized.includes("token"));
  assert.ok(f.calls.some(x => x.sql.includes("current_setting('app.tenant_id')")));
  assert.equal(f.calls.at(-1)?.sql, "COMMIT");
});
test("mutation requires origin before verifying user or connecting database", async () => {
  const f = mock("owner");
  let sessions = 0;
  const handler = createAdminIntakeHandler(f.pool, async () => { sessions++; return verified; });
  const response = await handler(new Request(base + "/api/admin/requests", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Request" })
  }));
  assert.equal(response.status, 403);
  assert.equal(sessions, 0);
  assert.equal(f.calls.length, 0);
});
test("owner may create a request; bearer secret is returned once, never stored", async () => {
  const f = mock("owner");
  const response = await f.handler(new Request(base + "/api/admin/requests", {
    method: "POST", headers,
    body: JSON.stringify({
      title: "New intake", clientLabel: "Client",
      items: [{ label: "Brief", kind: "text" }], linkLifetimeDays: 7,
    })
  }));
  assert.equal(response.status, 201);
  const result = await response.json() as { token: string };
  assert.ok(result.token.startsWith(tenantId + "."));
  const insert = f.calls.find(x => x.sql.includes("INSERT INTO intake_requests"));
  assert.ok(insert);
  assert.ok(Buffer.isBuffer(insert.args?.[2]));
  assert.deepEqual(insert.args?.[2], createHash("sha256").update(result.token).digest());
});
test("viewer cannot create an intake request", async () => {
  const f = mock("viewer");
  const response = await f.handler(new Request(base + "/api/admin/requests", {
    method: "POST", headers,
    body: JSON.stringify({
      title: "New intake", clientLabel: "Client",
      items: [{ label: "Brief", kind: "text" }], linkLifetimeDays: 7,
    })
  }));
  assert.equal(response.status, 403);
  assert.ok(!f.calls.some(x => x.sql.includes("INSERT INTO intake_requests")));
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
});
test("revoke and review require tenant membership and emit audit inside transaction", async () => {
  const f = mock("admin");
  const revoke = await f.handler(new Request(base + "/api/admin/requests/" + requestId + "/revoke", {
    method: "POST", headers, body: "{}",
  }));
  assert.equal(revoke.status, 200);
  const review = await f.handler(new Request(base + "/api/admin/requests/" + requestId
    + "/items/" + itemId + "/review", {
    method: "POST", headers, body: JSON.stringify({ decision: "approved", revision: 1 }),
  }));
  assert.equal(review.status, 200);
  assert.ok(f.calls.filter(x => x.sql.includes("INSERT INTO audit_events")).length >= 2);
});
test("revoke conflicts return 409 and do not commit", async () => {
  const f = mock("admin", { deniedWrite: true });
  const response = await f.handler(new Request(base + "/api/admin/requests/" + requestId + "/revoke", {
    method: "POST", headers, body: "{}"
  }));
  assert.equal(response.status, 409);
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
});

test("only authorized reviewers may read latest tenant-scoped submissions, no object keys", async () => {
  const calls: string[] = [];
  const tenantPool = { async connect() { return {
    async query(sql: string) {
      calls.push(sql);
      if (sql.includes("tenant_auth_members")) return { rows: [{ role: "reviewer" }] };
      if (sql.includes("SELECT DISTINCT ON (s.item_id)")) return { rows: [{
        item_id: itemId, label: "Brief", kind: "text", state: "submitted",
        revision: 2, answer_text: "A client brief", has_file: false,
        submitted_at: new Date(),
      }] };
      return { rows: [] };
    }, release() {},
  }; } };
  const verified = async () => ({
    authenticated: true as const, source: "better-auth" as const,
    authUserId: "reviewer-user", tenantId,
  });
  const handler = createAdminIntakeHandler(tenantPool, verified);
  const response = await handler(new Request(
    base + "/api/admin/requests/" + requestId + "/submissions",
  ));
  assert.equal(response.status, 200);
  const result = await response.json() as Record<string, unknown>;
  assert.ok(JSON.stringify(result).includes("A client brief"));
  assert.ok(!JSON.stringify(result).includes("object_key"));
  assert.ok(calls.some(sql => sql.includes("current_setting('app.tenant_id')")));
  assert.ok(calls.some(sql => sql === "COMMIT"));
});
