import assert from "node:assert/strict";
import test from "node:test";
import { dispatchTenantNotifications } from "../src/notification-dispatch.ts";
import type { BetterAuthIdentity } from "../src/better-auth-tenant.ts";

const tenantId = "0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const identity: BetterAuthIdentity = {
  authenticated: true, source: "better-auth",
  tenantId, authUserId: "owner-user",
};

function fakeDb(opts: { recipient?: string | null; failAck?: boolean } = {}) {
  const log: string[] = [];
  const argHistory: Array<unknown[] | undefined> = [];
  let claimed = false;
  const pool = {
    async connect() {
      return {
        async query(sql: string, args?: unknown[]) {
          log.push(sql);
          argHistory.push(args);
          if (sql.includes("FROM tenant_auth_members"))
            return { rows: [{ role: "owner" }] };
          if (sql.includes("UPDATE delivery_outbox AS d")) {
            if (claimed) return { rows: [] };
            claimed = true;
            return { rows: [{
              id: "9cf2a9ba-2bb6-4a92-91ef-1b2f3d456789",
              event_type: "intake.link_revoked",
              payload: { entityId: "6bff9d41-c5ae-4599-a481-48c46b67acb0" },
              attempts: 1,
            }] };
          }
          if (sql.includes("SELECT client_email FROM intake_requests"))
            return { rows: [{ client_email: opts.recipient ?? null }] };
          if (sql.includes("provider_message_id = $3") || sql.includes("state='dead'")) {
            return { rows: opts.failAck ? [] : [{ id: "delivery" }] };
          }
          return { rows: [] };
        },
        release() { log.push("RELEASE"); argHistory.push(undefined); },
      };
    },
  };
  return { pool, log, argHistory };
}

test("provider send occurs only after the lease transaction commits", async () => {
  const f = fakeDb({ recipient: "client@example.test" });
  let sent = 0;
  const result = await dispatchTenantNotifications(f.pool, identity, {
    async send(input) {
      sent++;
      assert.equal(f.log.filter(x => x === "COMMIT").length, 1);
      assert.equal(f.log.at(-1), "RELEASE");
      assert.equal(input.to, "client@example.test");
      assert.ok(input.idempotencyKey.startsWith("intake:" + tenantId + ":"));
      assert.equal(input.text.includes("https://"), false);
      return { providerId: "resend-ok" };
    },
  }, 1);
  assert.deepEqual(result, { sent: 1, skipped: 0, uncertain: 0 });
  assert.equal(sent, 1);
  assert.equal(f.log.filter(x => x === "COMMIT").length, 2);
  const receiptIndex = f.log.findIndex(x => x.includes("provider_message_id = $3"));
  assert.ok(receiptIndex >= 0);
  assert.deepEqual(f.argHistory[receiptIndex]?.slice(-1), ["resend-ok"]);
});

test("missing opt-in address skips delivery without provider requests", async () => {
  const f = fakeDb();
  let sent = 0;
  const result = await dispatchTenantNotifications(f.pool, identity, {
    async send() { sent++; return { providerId: "unexpected" }; },
  }, 1);
  assert.deepEqual(result, { sent: 0, skipped: 1, uncertain: 0 });
  assert.equal(sent, 0);
  assert.ok(f.log.some(s => s.includes("state='dead'")));
  assert.equal(f.log.filter(x => x === "COMMIT").length, 1);
});

test("ambiguous delivery keeps an outstanding lease; no retry or ack", async () => {
  const f = fakeDb({ recipient: "client@example.test" });
  let attempts = 0;
  const result = await dispatchTenantNotifications(f.pool, identity, {
    async send() { attempts++; throw Error("network timeout after send"); },
  }, 1);
  assert.deepEqual(result, { sent: 0, skipped: 0, uncertain: 1 });
  assert.equal(attempts, 1);
  assert.ok(!f.log.some(s => s.includes("state='sent'")));
  assert.equal(f.log.filter(x => x === "COMMIT").length, 1);
});

test("failed acknowledgment does not relaunch provider delivery", async () => {
  const f = fakeDb({ recipient: "client@example.test", failAck: true });
  let attempts = 0;
  const result = await dispatchTenantNotifications(f.pool, identity, {
    async send() { attempts++; return { providerId: "accepted" }; },
  }, 1);
  assert.deepEqual(result, { sent: 0, skipped: 0, uncertain: 1 });
  assert.equal(attempts, 1);
  assert.ok(f.log.includes("ROLLBACK"));
});

test("bad batch size fails without database or provider access", async () => {
  const f = fakeDb({ recipient: "client@example.test" });
  await assert.rejects(
    dispatchTenantNotifications(f.pool, identity, { async send() {
      throw Error("must not be called");
    } }, 100),
    /invalid_delivery_settings/,
  );
  assert.deepEqual(f.log, []);
});
