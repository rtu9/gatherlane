import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createPublicIntakeHandler } from "../src/public-intake-api.ts";

const tenant = "0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const token = tenant + "." + "a".repeat(43);
const requestId = "2c103570-bf19-4dc8-901e-fc21dfdd5220";
const itemId = "6bff9d41-c5ae-4599-a481-48c46b67acb0";
const base = "https://gatherlane.example.test";
function fake(options?: { proof?: "active" | "missing" | "revoked"; conflict?: boolean }) {
  const calls: Array<{ sql: string; args?: unknown[] }> = [];
  let released = 0;
  const pool = {
    async connect() {
      return {
        async query(sql: string, args?: unknown[]) {
          calls.push({ sql, args });
          if (sql.includes("link_sha256 = $1")) {
            const expected = createHash("sha256").update(token).digest();
            if (
              !Buffer.isBuffer(args?.[0]) ||
              !args[0].equals(expected) ||
              options?.proof === "missing"
            )
              return { rows: [] };
            return {
              rows: [
                {
                  id: requestId,
                  link_expires_at: new Date(Date.now() + 3600000),
                  link_revoked_at: options?.proof === "revoked" ? new Date() : null,
                },
              ],
            };
          }
          if (sql.includes("SELECT title, client_label")) {
            return {
              rows: [
                {
                  title: "Project intake",
                  client_label: "Client",
                  link_expires_at: new Date(Date.now() + 3600000),
                },
              ],
            };
          }
          if (sql.includes("SELECT id, label, kind, state")) {
            return {
              rows: [
                {
                  id: itemId,
                  label: "Brief",
                  kind: "text",
                  state: "pending",
                  rejection_reason: null,
                  revision: 0,
                },
              ],
            };
          }
          if (sql.includes("SELECT kind, state"))
            return { rows: [{ kind: "text", state: "pending" }] };
          if (sql.includes("UPDATE intake_items"))
            return { rows: options?.conflict ? [] : [{ revision: 1 }] };
          return { rows: [] };
        },
        release() {
          released += 1;
        },
      };
    },
  };
  return { pool, calls, releaseCount: () => released };
}
test("verified capability reads only scoped public presentation", async () => {
  const f = fake();
  const handle = createPublicIntakeHandler(f.pool);
  const response = await handle(new Request(base + "/api/public/" + token));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const payload = (await response.json()) as Record<string, unknown>;
  assert.equal(payload.title, "Project intake");
  assert.equal(JSON.stringify(payload).includes(token), false);
  assert.equal(f.calls.at(-1)?.sql, "COMMIT");
  assert.equal(f.releaseCount(), 1);
});
test("submitted text is versioned in tenant transaction and capability is not echoed", async () => {
  const f = fake();
  const handle = createPublicIntakeHandler(f.pool);
  const response = await handle(
    new Request(base + "/api/public/" + token + "/items/" + itemId + "/submit", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ answer: "Here is our project brief" }),
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: itemId, status: "submitted", revision: 1 });
  const inserted = f.calls.find((c) => c.sql.includes("INSERT INTO intake_submissions"));
  assert.deepEqual(inserted?.args, [itemId, 1, "Here is our project brief"]);
  assert.equal(f.calls.at(-1)?.sql, "COMMIT");
});
test("invalid and revoked links never execute application reads", async () => {
  for (const proof of ["missing", "revoked"] as const) {
    const f = fake({ proof });
    const response = await createPublicIntakeHandler(f.pool)(
      new Request(base + "/api/public/" + token),
    );
    assert.equal(response.status, proof === "missing" ? 404 : 410);
    assert.ok(!f.calls.some((c) => c.sql.includes("SELECT title, client_label")));
    assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
  }
});
test("cross-origin and oversized submissions fail before SQL connect", async () => {
  const f = fake();
  const handle = createPublicIntakeHandler(f.pool);
  const endpoint = base + "/api/public/" + token + "/items/" + itemId + "/submit";
  const foreign = await handle(
    new Request(endpoint, {
      method: "POST",
      headers: {
        origin: "https://evil.example.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({ answer: "payload" }),
    }),
  );
  assert.equal(foreign.status, 403);
  const large = await handle(
    new Request(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({ answer: "A".repeat(6000) }),
    }),
  );
  assert.equal(large.status, 413);
  assert.equal(f.calls.length, 0);
});
test("competing submissions return 409 and roll back", async () => {
  const f = fake({ conflict: true });
  const handle = createPublicIntakeHandler(f.pool);
  const response = await handle(
    new Request(base + "/api/public/" + token + "/items/" + itemId + "/submit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer: "Competing edit" }),
    }),
  );
  assert.equal(response.status, 409);
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
});
