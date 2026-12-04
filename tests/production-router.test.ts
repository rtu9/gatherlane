import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handleProductionRequest } from "../src/production-bootstrap.ts";
import {
  createProductionIntakeRouter, productionIntakeHandle,
  type ProductionIntakeServices,
} from "../src/production-router.ts";

const tenant = "0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const token = tenant + "." + "a".repeat(43);
const domain = "https://gatherlane.example.test";
function fake(allow: ProductionIntakeServices["allowPublicRequest"]) {
  const sql: string[] = [];
  let connections = 0;
  const pool = {
    async connect() {
      connections += 1;
      return {
        async query(statement: string, values?: unknown[]) {
          sql.push(statement);
          if (statement.includes("auth_organization_map"))
            return { rows: [{ tenant_id: tenant }] };
          if (statement.includes("tenant_auth_members")) return { rows: [{ role: "admin" }] };
          if (statement.includes("link_sha256 = $1")) {
            const expected = createHash("sha256").update(token).digest();
            return { rows: Buffer.isBuffer(values?.[0]) && values[0].equals(expected) ? [
              { id: "2c103570-bf19-4dc8-901e-fc21dfdd5220",
                link_expires_at: new Date(Date.now() + 3600_000), link_revoked_at: null }
            ] : [] };
          }
          if (statement.includes("SELECT title, client_label")) return { rows: [
            { title: "Real private intake", client_label: "Client",
              link_expires_at: new Date(Date.now() + 3600_000) }
          ] };
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const auth = { api: {
    async getSession({ headers }: { headers: Headers }) {
      return headers.get("cookie") === "session=allowed" ? {
        user: { id: "auth-user" },
        session: { id: "session-1", expiresAt: new Date(Date.now() + 3600_000),
          activeOrganizationId: tenant },
      } : null;
    },
  } };
  const router = createProductionIntakeRouter({ pool, auth, allowPublicRequest: allow });
  return { router, sql, connections: () => connections };
}
test("unconfigured production endpoint returns 503 and never exposes demo data", async () => {
  const response = await productionIntakeHandle(new Request(domain + "/api/admin/requests"));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "production_services_not_configured" });
});
test("production refuses readiness with identity and database but no private storage", async () => {
  const env = process.env;
  process.env = {
    NODE_ENV: "production",
    BETTER_AUTH_SERVER_ORIGIN: "https://identity.example.test",
    DATABASE_URL: "postgresql://fixture:fixture@database.example.test/intake",
  };
  try {
    const response = await handleProductionRequest(new Request(domain + "/api/health"));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "private_storage_incompletely_configured" });
  } finally {
    process.env = env;
  }
});
test("production readiness checks the intake schema without requiring a user session", async () => {
  const f = fake(async () => { throw Error("unexpected limiter call"); });
  const response = await f.router(new Request(domain + "/api/health"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ready" });
  assert.deepEqual(f.sql, ["SELECT id FROM intake_requests LIMIT 0"]);
});
test("durable public limiter denial stops before SQL and does not expose token", async () => {
  let suppliedHash = "";
  const f = fake(async input => {
    suppliedHash = input.capabilityHash;
    return false;
  });
  const response = await f.router(new Request(domain + "/api/public/" + token));
  assert.equal(response.status, 429);
  assert.equal(f.connections(), 0);
  assert.equal(suppliedHash, createHash("sha256").update(token).digest("hex"));
  assert.equal(suppliedHash.includes(token), false);
});
test("rate-limiter failure blocks public capability access", async () => {
  const f = fake(async () => { throw Error("limiter unavailable"); });
  const response = await f.router(new Request(domain + "/api/public/" + token));
  assert.equal(response.status, 503);
  assert.equal(f.connections(), 0);
});
test("protected admin request verifies actual session before PostgreSQL connection", async () => {
  const f = fake(async () => true);
  const anonymous = await f.router(new Request(domain + "/api/admin/requests", {
    headers: { "x-tenant-id": tenant }
  }));
  assert.equal(anonymous.status, 401);
  assert.equal(f.connections(), 0);
  const signed = await f.router(new Request(domain + "/api/admin/requests", {
    headers: { cookie: "session=allowed" }
  }));
  assert.equal(signed.status, 200);
  assert.ok(f.sql.some(x => x.includes("tenant_auth_members")));
});
test("validated public capability flows through SQL only after limiter success", async () => {
  const f = fake(async () => true);
  const response = await f.router(new Request(domain + "/api/public/" + token));
  assert.equal(response.status, 200);
  const body = await response.json() as { title: string };
  assert.equal(body.title, "Real private intake");
  assert.ok(f.sql.some(x => x.includes("link_sha256 = $1")));
});
