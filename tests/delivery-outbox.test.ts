import test from "node:test";
import assert from "node:assert/strict";
import {
  claimTenantDeliveries, listUncertainDeliveries, markDeliverySent,
} from "../src/delivery-outbox.ts";
import type { TenantScope } from "../src/better-auth-tenant.ts";

const scope: TenantScope = {
  tenantId: "0edfb9fc-b33d-4b18-a25b-2bc079de6528",
  authUserId: "operator", role: "admin",
};
function fake(rows: unknown[] = []) {
  const calls: Array<{ sql: string; args?: unknown[] }> = [];
  const client = {
    async query(sql: string, args?: unknown[]) {
      calls.push({ sql, args });
      return { rows };
    },
    release() {},
  };
  return { client, calls };
}
test("claim uses transaction-local RLS, bounded SKIP LOCKED and never replays expired leases", async () => {
  const f = fake([{ id: "d1", event_type: "intake.item_reviewed",
    payload: { entityId: "item-1" }, attempts: 1 }]);
  assert.deepEqual(await claimTenantDeliveries(f.client, scope, 5, 60), [{
    id: "d1", eventType: "intake.item_reviewed", entityId: "item-1", attempt: 1,
  }]);
  assert.ok(f.calls[0]?.sql.includes("FOR UPDATE SKIP LOCKED"));
  assert.ok(f.calls[0]?.sql.includes("current_setting('app.tenant_id')"));
  assert.ok(f.calls[0]?.sql.includes("state = 'pending'"));
  assert.ok(!f.calls[0]?.sql.includes("leased_until < now()"));
});
test("viewer and invalid lease settings cannot claim rows", async () => {
  const f = fake([]);
  await assert.rejects(claimTenantDeliveries(f.client, { ...scope, role: "viewer" }, 5, 60),
    /tenant_role_forbidden/);
  await assert.rejects(claimTenantDeliveries(f.client, scope, 51, 60),
    /invalid_delivery_settings/);
  await assert.rejects(claimTenantDeliveries(f.client, scope, 1, 10),
    /invalid_delivery_settings/);
  assert.equal(f.calls.length, 0);
});
test("acknowledgement is compare-and-set on tenant, lease state and attempt", async () => {
  const f = fake([{ id: "d1" }]);
  await markDeliverySent(f.client, scope, "d1", 1, "provider-id-12345");
  assert.deepEqual(f.calls[0]?.args, ["d1", 1, "provider-id-12345"]);
  assert.ok(f.calls[0]?.sql.includes("provider_message_id = $3"));
  assert.ok(f.calls[0]?.sql.includes("attempts = $2 AND state = 'leased'"));
  await assert.rejects(markDeliverySent(f.client, scope, "d1", 0, "provider-id-12345"), /invalid_delivery_attempt/);
  await assert.rejects(markDeliverySent(f.client, scope, "d1", 1, " "), /invalid_delivery_receipt/);
});
test("stuck deliveries can be inspected without automatically resending", async () => {
  const f = fake([]);
  assert.deepEqual(await listUncertainDeliveries(f.client, scope), []);
  assert.ok(f.calls[0]?.sql.includes("leased_until < now()"));
  assert.ok(!f.calls[0]?.sql.includes("UPDATE delivery_outbox"));
});
