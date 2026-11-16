import test from "node:test";
import assert from "node:assert/strict";
import { withTenantTransaction } from "../src/tenant-transaction.ts";
const principal = {
  authenticated: true,
  source: "AV",
  subject: "user",
  tenantId: "0edfb9fc-b33d-4b18-a25b-2bc079de6528",
};
function fake() {
  const calls: Array<{ s: string; a?: unknown[] }> = [];
  let released = false;
  const pool = {
    async connect() {
      return {
        async query(s: string, a?: unknown[]) {
          calls.push({ s, a });
        },
        release() {
          released = true;
        },
      };
    },
  };
  return { pool, calls, isReleased: () => released };
}
test("tenant transaction uses parameter and commits", async () => {
  const f = fake(),
    n = await withTenantTransaction(f.pool, principal, async (c) => {
      await c.query("SELECT 1");
      return 42;
    });
  assert.equal(n, 42);
  assert.deepEqual(
    f.calls.map((x) => x.s),
    ["BEGIN", "SELECT set_config('app.tenant_id',$1,true)", "SELECT 1", "COMMIT"],
  );
  assert.deepEqual(f.calls[1].a, [principal.tenantId]);
  assert.equal(f.isReleased(), true);
});
test("rejects unverified browser tenant and rolls back", async () => {
  const f = fake();
  await assert.rejects(
    withTenantTransaction(f.pool, { ...principal, source: "browser" }, async () => 42),
    /AV tenant principal/,
  );
  assert.equal(f.calls.length, 0);
  const g = fake();
  await assert.rejects(
    withTenantTransaction(g.pool, principal, async () => {
      throw Error("failed");
    }),
    /failed/,
  );
  assert.equal(g.calls.at(-1)?.s, "ROLLBACK");
});
