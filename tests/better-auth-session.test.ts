import test from "node:test";
import assert from "node:assert/strict";
import { createBetterAuthSessionVerifier } from "../src/better-auth-session.ts";

const tenantId = "0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const url = "https://gatherlane.example.test/api/admin/requests";
function fake(data: unknown) {
  const forwarded: Headers[] = [];
  const verify = createBetterAuthSessionVerifier({
    api: {
      async getSession({ headers }: { headers: Headers }) {
        forwarded.push(headers);
        return data as {
          user?: { id?: unknown };
          session?: { id?: unknown; expiresAt?: unknown; activeOrganizationId?: unknown };
        } | null;
      }
    }
  });
  return { verify, forwarded };
}
test("verified active Better Auth session yields tenant principal from organization session", async () => {
  const f = fake({
    user: { id: "auth-123" },
    session: {
      id: "session-xyz",
      activeOrganizationId: tenantId,
      expiresAt: new Date(Date.now() + 3600000),
    }
  });
  const request = new Request(url, { headers: { cookie: "better-auth.session_token=opaque" } });
  const result = await f.verify(request);
  assert.deepEqual(result, {
    authenticated: true, source: "better-auth",
    tenantId, authUserId: "auth-123"
  });
  assert.equal(f.forwarded[0]?.get("cookie"), "better-auth.session_token=opaque");
});
test("expired, absent and malformed sessions fail closed", async () => {
  const future = new Date(Date.now() + 3600000);
  for (const data of [
    null,
    { user: { id: "user" } },
    { user: { id: "user" }, session: { id: "s", expiresAt: future } },
    { user: { id: "user" }, session: { id: "s", activeOrganizationId: "browser-tenant", expiresAt: future } },
    { user: { id: "user" }, session: { id: "s", activeOrganizationId: tenantId, expiresAt: new Date(0) } },
    { user: { id: "" }, session: { id: "s", activeOrganizationId: tenantId, expiresAt: future } },
  ]) {
    const f = fake(data);
    assert.equal(await f.verify(new Request(url)), null);
  }
});
test("never accepts a tenant header in place of the official session", async () => {
  const f = fake(null);
  const request = new Request(url, {
    headers: { "x-tenant-id": tenantId, "x-auth-user": "attacker", "x-demo-admin-key": "secret" }
  });
  assert.equal(await f.verify(request), null);
  assert.equal(f.forwarded.length, 1);
});

test("opaque Better Auth organization ID resolves to a server-provisioned tenant", async () => {
  let requestedOrg = "";
  const org = "org_nanoid_7HjKx1";
  const verifier = createBetterAuthSessionVerifier({
    api: { async getSession() {
      return { user: { id: "user" }, session: {
        id: "session", activeOrganizationId: org,
        expiresAt: new Date(Date.now() + 60_000),
      } };
    } },
  }, async id => { requestedOrg = id; return tenantId; });
  const principal = await verifier(new Request(url));
  assert.equal(requestedOrg, org);
  assert.equal(principal?.tenantId, tenantId);
});
