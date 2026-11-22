import test from "node:test";
import assert from "node:assert/strict";
import { confirmUncertainDelivery } from "../src/delivery-outbox.ts";
import type { TenantScope } from "../src/better-auth-tenant.ts";

const scope: TenantScope = {
  tenantId: "0edfb9fc-b33d-4b18-a25b-2bc079de6528",
  authUserId: "operator", role: "admin",
};
const deliveryId = "9cf2a9ba-2bb6-4a92-91ef-1b2f3d456789";
function fake(conflict = false) {
  const statements: Array<{ sql: string; args?: unknown[] }> = [];
  const client = {
    async query(sql: string, args?: unknown[]) {
      statements.push({ sql, args });
      if (sql.includes("UPDATE delivery_outbox")) {
        return { rows: conflict ? [] : [{ id: deliveryId }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  return { client, statements };
}
test("confirmed delivery requires expired lease, compare-and-set and audit", async () => {
  const f = fake();
  await confirmUncertainDelivery(f.client, scope, deliveryId, 1, "email_receipt_12345");
  assert.ok(f.statements[0]!.sql.includes("state='leased'"));
  assert.ok(f.statements[0]!.sql.includes("provider_message_id=$3"));
  assert.ok(f.statements[0]!.sql.includes("leased_until < now()"));
  assert.deepEqual(f.statements[0]!.args,
    [deliveryId, 1, "email_receipt_12345", "operator"]);
  assert.ok(f.statements[1]!.sql.includes("INSERT INTO audit_events"));
  assert.equal(JSON.stringify(f.statements).includes("client@example"), false);
});
test("role mismatch and invalid receipt fail without SQL", async () => {
  const f = fake();
  await assert.rejects(confirmUncertainDelivery(
    f.client, { ...scope, role: "viewer" }, deliveryId, 1, "email_receipt_12345",
  ), /tenant_role_forbidden/);
  await assert.rejects(confirmUncertainDelivery(
    f.client, scope, deliveryId, 1, "bad ID with space",
  ), /invalid_delivery_attestation/);
  assert.equal(f.statements.length, 0);
});
test("concurrent or already-acknowledged confirmations cannot double-ack", async () => {
  const f = fake(true);
  await assert.rejects(confirmUncertainDelivery(
    f.client, scope, deliveryId, 1, "email_receipt_12345",
  ), /delivery_ack_conflict/);
  assert.equal(f.statements.length, 1);
});
