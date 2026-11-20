import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  withPublicIntakeTransaction,
  readPublicIntake,
  submitPublicIntakeText,
} from "../src/public-intake-postgres.ts";

const tenantId = "0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const requestId = "2c103570-bf19-4dc8-901e-fc21dfdd5220";
const itemId = "6bff9d41-c5ae-4599-a481-48c46b67acb0";
const token = tenantId + "." + "a".repeat(43);

function fake(options?: {
  proof?: "active" | "expired" | "revoked" | "missing";
  state?: "pending" | "approved" | "rejected";
  kind?: "text" | "url" | "file";
  conflict?: boolean;
}) {
  const calls: Array<{ sql: string; args?: unknown[] }> = [];
  let releases = 0;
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
                  link_expires_at:
                    options?.proof === "expired" ? new Date(0) : new Date(Date.now() + 86_400_000),
                  link_revoked_at: options?.proof === "revoked" ? new Date() : null,
                },
              ],
            };
          }
          if (sql.includes("SELECT title, client_label")) {
            return {
              rows: [
                {
                  title: "Intake",
                  client_label: "Client",
                  link_expires_at: new Date(Date.now() + 86_400_000),
                },
              ],
            };
          }
          if (sql.includes("SELECT id, label, kind, state")) {
            return {
              rows: [
                {
                  id: itemId,
                  label: "Name",
                  kind: "text",
                  state: "pending",
                  rejection_reason: null,
                  revision: 0,
                },
              ],
            };
          }
          if (sql.includes("SELECT kind, state")) {
            return {
              rows: [{ kind: options?.kind || "text", state: options?.state || "pending" }],
            };
          }
          if (sql.includes("UPDATE intake_items")) {
            return { rows: options?.conflict ? [] : [{ revision: 1 }] };
          }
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

test("invalid public capability never starts a SQL transaction", async () => {
  const f = fake();
  await assert.rejects(
    withPublicIntakeTransaction(f.pool, "forged", async () => 1),
    /public_link_unavailable/,
  );
  await assert.rejects(
    withPublicIntakeTransaction(f.pool, tenantId + "." + "a".repeat(42), async () => 1),
    /public_link_unavailable/,
  );
  assert.equal(f.calls.length, 0);
});

test("untrusted tenant routing hint is insufficient without a matching hash", async () => {
  const f = fake({ proof: "missing" });
  await assert.rejects(
    withPublicIntakeTransaction(f.pool, token, async () => 1),
    /public_link_unavailable/,
  );
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
  assert.deepEqual(f.calls[1]?.args, [tenantId]);
  assert.equal(f.releases, 1);
});

test("expired and revoked capabilities never expose intake records", async () => {
  for (const proof of ["expired", "revoked"] as const) {
    const f = fake({ proof });
    await assert.rejects(
      withPublicIntakeTransaction(f.pool, token, async () => {
        throw Error("must not run");
      }),
      new RegExp("public_link_" + proof),
    );
    assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
  }
});

test("active capability reads only scoped presentation, never submissions or token", async () => {
  const f = fake();
  const result = await withPublicIntakeTransaction(f.pool, token, readPublicIntake);
  assert.equal(result.title, "Intake");
  assert.deepEqual(
    result.items.map((item) => item.id),
    [itemId],
  );
  assert.equal(JSON.stringify(result).includes(token), false);
  assert.equal(f.calls.at(-1)?.sql, "COMMIT");
  assert.equal(f.releases, 1);
});

test("public intake submission is serialized, versioned and auditable", async () => {
  const f = fake();
  const result = await withPublicIntakeTransaction(f.pool, token, (client, scope) =>
    submitPublicIntakeText(client, scope, itemId, "A controlled response"),
  );
  assert.deepEqual(result, { id: itemId, status: "submitted", revision: 1 });
  const submission = f.calls.find((call) => call.sql.includes("INSERT INTO intake_submissions"));
  assert.deepEqual(submission?.args, [itemId, 1, "A controlled response"]);
  assert.ok(f.calls.some((call) => call.sql.includes("INSERT INTO audit_events")));
  assert.equal(f.calls.at(-1)?.sql, "COMMIT");
});

test("file submission cannot bypass private object storage and review states", async () => {
  for (const options of [{ kind: "file" as const }, { state: "approved" as const }]) {
    const f = fake(options);
    await assert.rejects(
      withPublicIntakeTransaction(f.pool, token, (client, scope) =>
        submitPublicIntakeText(client, scope, itemId, "Test file content"),
      ),
      /private_file_storage_not_configured|intake_item_not_editable/,
    );
    assert.ok(!f.calls.some((call) => call.sql.includes("INSERT INTO intake_submissions")));
  }
});

test("concurrent competing submissions do not produce duplicate revisions", async () => {
  const f = fake({ conflict: true });
  await assert.rejects(
    withPublicIntakeTransaction(f.pool, token, (client, scope) =>
      submitPublicIntakeText(client, scope, itemId, "A text answer"),
    ),
    /intake_concurrent_submission/,
  );
  assert.equal(f.calls.at(-1)?.sql, "ROLLBACK");
  assert.ok(!f.calls.some((call) => call.sql.includes("INSERT INTO intake_submissions")));
});

test("URL answers reject credentials and script schemes", async () => {
  const f = fake({ kind: "url" });
  await assert.rejects(
    withPublicIntakeTransaction(f.pool, token, (client, scope) =>
      submitPublicIntakeText(client, scope, itemId, "https://username:password@example.com"),
    ),
    /invalid_intake_url/,
  );
  await assert.rejects(
    withPublicIntakeTransaction(f.pool, token, (client, scope) =>
      submitPublicIntakeText(client, scope, itemId, "javascript:alert(1)"),
    ),
    /invalid_intake_url/,
  );
});
