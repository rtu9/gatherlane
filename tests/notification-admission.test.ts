import assert from "node:assert/strict";
import test from "node:test";
import { dispatchTenantNotifications } from "../src/notification-dispatch.ts";
import type { BetterAuthIdentity } from "../src/better-auth-tenant.ts";

const identity: BetterAuthIdentity = {
  source: "better-auth", authenticated: true,
  tenantId: "0edfb9fc-b33d-4b18-a25b-2bc079de6528", authUserId: "owner-user",
};

function fixture() {
  const pending = ["delivery-a", "delivery-b", "delivery-c"];
  const leased: string[] = [];
  const skipped: string[] = [];
  let role = "owner";
  const recipients = new Map(pending.map(id => [id, "client@example.test"] as const));
  const pool = {
    async connect() {
      return {
        async query(sql: string, args?: unknown[]) {
          if (sql.includes("FROM tenant_auth_members")) return { rows: [{ role }] };
          if (sql.includes("UPDATE delivery_outbox AS d")) {
            const ids = pending.splice(0, Number(args?.[0]));
            leased.push(...ids);
            return { rows: ids.map(id => ({ id, event_type: "intake.link_revoked", payload: { entityId: id }, attempts: 1 })) };
          }
          if (sql.includes("SELECT client_email")) return { rows: [{ client_email: recipients.get(String(args?.[0])) ?? null }] };
          if (sql.includes("state='dead'")) skipped.push(String(args?.[0]));
          return { rows: [{ id: "ack" }] };
        },
        release() {},
      };
    },
  };
  return { pool, pending, leased, skipped, recipients, setRole(value: string) { role = value; } };
}

test("subsequent deliveries remain unclaimed if operator loses permission", async () => {
  const f = fixture();
  let sends = 0;
  await assert.rejects(dispatchTenantNotifications(f.pool, identity, {
    async send() { sends++; f.setRole("viewer"); return { providerId: "receipt-one" }; },
  }, 3), /tenant_role_forbidden/);
  assert.equal(sends, 1);
  assert.deepEqual(f.leased, ["delivery-a"]);
  assert.deepEqual(f.pending, ["delivery-b", "delivery-c"]);
});

test("a recipient who opts out during an earlier send is skipped", async () => {
  const f = fixture();
  const sent: string[] = [];
  const result = await dispatchTenantNotifications(f.pool, identity, {
    async send(input) {
      sent.push(input.idempotencyKey.split(":").at(-1)!);
      f.recipients.delete("delivery-b");
      return { providerId: "receipt-" + sent.length };
    },
  }, 2);
  assert.deepEqual(sent, ["delivery-a"]);
  assert.deepEqual(f.skipped, ["delivery-b"]);
  assert.deepEqual(result, { sent: 1, skipped: 1, uncertain: 0 });
  assert.deepEqual(f.pending, ["delivery-c"]);
});

test("at most one delivery is leased before the first provider call", async () => {
  const f = fixture();
  let sends = 0;
  const result = await dispatchTenantNotifications(f.pool, identity, {
    async send() { sends++; assert.equal(f.leased.length, sends); return { providerId: "receipt-" + sends }; },
  }, 2);
  assert.deepEqual(result, { sent: 2, skipped: 0, uncertain: 0 });
  assert.deepEqual(f.pending, ["delivery-c"]);
});
