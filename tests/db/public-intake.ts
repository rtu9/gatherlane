import assert from "node:assert/strict";
import { Pool } from "pg";
import { checkProductionIntake } from "./production-intake.ts";
import { withBetterAuthTenantTransaction } from "../../src/better-auth-tenant.ts";
import {
  createIntakeRequest,
  renewIntakeRequestLink,
  reviewIntakeItem,
} from "../../src/intake-postgres.ts";
import { createPublicIntakeHandler } from "../../src/public-intake-api.ts";
import { assertIntakeDatabaseRole } from "../../src/pg-runtime.ts";

export async function checkPublicIntake(port: number, password: string): Promise<void> {
  const pool = new Pool({
    host: "127.0.0.1",
    port,
    user: "isolation_app",
    password,
    database: "isolation_test",
  });
  try {
    await assertIntakeDatabaseRole(pool);
    const superuserPool = new Pool({
      host: "127.0.0.1", port, user: "postgres", password, database: "isolation_test",
    });
    try {
      await assert.rejects(assertIntakeDatabaseRole(superuserPool), /unsafe_production_database_role/);
      await checkProductionIntake(pool, superuserPool);
    } finally {
      await superuserPool.end();
    }
    const identity = {
      source: "better-auth",
      authenticated: true,
      authUserId: "auth:a",
      tenantId: "11111111-1111-4111-8111-111111111111",
    };
    const created = await withBetterAuthTenantTransaction(pool, identity, (client, scope) =>
      createIntakeRequest(client, scope, {
        title: "Disposable intake",
        clientLabel: "SQL integration",
        linkLifetimeDays: 1,
        items: [{ label: "Brief", kind: "text" }],
      }),
    );
    const handle = createPublicIntakeHandler(pool);
    const endpoint = (token: string) => "http://localhost/api/public/" + token;
    const opened = await handle(new Request(endpoint(created.token)));
    assert.equal(opened.status, 200);
    const intake = (await opened.json()) as { items: Array<{ id: string }> };
    const invalidItem = await handle(
      new Request(endpoint(created.token) + "/items/" + "-".repeat(36) + "/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ answer: "Invalid item" }),
      }),
    );
    assert.equal(invalidItem.status, 404);
    const submit = () =>
      handle(
        new Request(endpoint(created.token) + "/items/" + intake.items[0]!.id + "/submit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ answer: "Disposable test brief" }),
        }),
      );
    const results = await Promise.all([submit(), submit()]);
    assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
    const review = (revision: number, decision: "approved" | "rejected") =>
      withBetterAuthTenantTransaction(pool, identity, (client, scope) =>
        reviewIntakeItem(client, scope, {
          requestId: created.id,
          itemId: intake.items[0]!.id,
          revision,
          decision,
          reason: "Please revise",
        }),
      );
    await review(1, "rejected");
    assert.equal((await submit()).status, 200);
    await assert.rejects(review(1, "approved"), /review_conflict_or_missing/);
    await review(2, "approved");
    const renewed = await withBetterAuthTenantTransaction(pool, identity, (client, scope) =>
      renewIntakeRequestLink(client, scope, created.id, 1),
    );
    assert.equal((await handle(new Request(endpoint(created.token)))).status, 404);
    assert.equal((await handle(new Request(endpoint(renewed.token)))).status, 200);
    console.log("PASS: PostgreSQL-backed capability read, concurrent submission and link rotation");
  } finally {
    await pool.end();
  }
}
