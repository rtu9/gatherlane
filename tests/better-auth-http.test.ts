import test from "node:test";
import assert from "node:assert/strict";
import { createRemoteBetterAuthPort } from "../src/better-auth-http.ts";
import { createBetterAuthSessionVerifier } from "../src/better-auth-session.ts";

const tenant = "0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const base = "https://gatherlane.example.test";
test("official session lookup forwards only cookie to pinned HTTPS auth origin", async () => {
  const port = createRemoteBetterAuthPort({
    origin: "https://identity.example.test",
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://identity.example.test/api/auth/get-session");
      assert.equal(init?.method, "GET");
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("cookie"), "better-auth.session=opaque");
      assert.equal(new Headers(init?.headers).get("x-tenant-id"), null);
      return new Response(JSON.stringify({
        user: { id: "verified-user" },
        session: {
          id: "verified-session",
          activeOrganizationId: tenant,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const verified = await createBetterAuthSessionVerifier(port)(
    new Request(base + "/api/admin/requests", {
      headers: { cookie: "better-auth.session=opaque", "x-tenant-id": "spoofed" },
    }),
  );
  assert.equal(verified?.tenantId, tenant);
  assert.equal(verified?.authUserId, "verified-user");
});
test("missing cookie fails without contacting identity service", async () => {
  const port = createRemoteBetterAuthPort({
    origin: "https://identity.example.test",
    fetchImpl: async () => { throw new Error("should not fetch"); },
  });
  assert.equal(await port.api.getSession({ headers: new Headers() }), null);
});
test("untrusted redirect origins and credential-bearing auth URLs are rejected", () => {
  for (const origin of [
    "http://identity.example.test",
    "https://attacker:pass@identity.example.test",
    "https://identity.example.test/user",
    "https://identity.example.test/?spoof=1",
  ]) assert.throws(() => createRemoteBetterAuthPort({ origin }), /invalid_better_auth_origin/);
});
test("upstream errors fail closed without falling back to browser headers", async () => {
  const port = createRemoteBetterAuthPort({
    origin: "https://identity.example.test",
    fetchImpl: async () => new Response("unavailable", { status: 503 }),
  });
  await assert.rejects(port.api.getSession({ headers: new Headers({
    cookie: "better-auth.session=opaque",
  }) }), /better_auth_service_unavailable/);
});
