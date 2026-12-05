import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool } from "pg";
import { createRemoteBetterAuthPort } from "../../src/better-auth-http.ts";
import { createClamAvScanner } from "../../src/clamav.ts";
import { createProductionIntakeRouter } from "../../src/production-router.ts";
import { createPostgresPublicLimiter } from "../../src/public-rate-limit.ts";
import { createResendMailAdapter } from "../../src/resend-mail.ts";
import { createS3PrivateStorage } from "../../src/s3-private-storage.ts";
import { checkIntakeBrowser } from "./intake-browser.ts";

const fixtureOrigin = "https://intake.example.test";

export async function checkProductionIntake(pool: Pool, admin: Pool) {
  const tenantA = "11111111-1111-4111-8111-111111111111";
  const tenantB = "22222222-2222-4222-8222-222222222222";
  await admin.query("INSERT INTO auth_organization_map(auth_org_id,tenant_id) VALUES ('fixture-org-a',$1),('fixture-org-b',$2)",
    [tenantA, tenantB]);
  await admin.query("INSERT INTO tenant_auth_members(tenant_id,auth_user_id,role) VALUES ($1,'auth:b','admin')",
    [tenantB]);

  const auth = createRemoteBetterAuthPort({
    origin: "https://identity.example.test",
    fetchImpl: async (input, init) => {
      assert.equal(String(input), "https://identity.example.test/api/auth/get-session");
      const cookie = new Headers(init?.headers).get("cookie");
      const account = cookie === "session=fixture-a" ? "a" : cookie === "session=fixture-b" ? "b" : null;
      if (!account) return new Response(null, { status: 401 });
      return Response.json({
        user: { id: "auth:" + account },
        session: { id: "session-" + account, expiresAt: new Date(Date.now() + 60_000),
          activeOrganizationId: "fixture-org-" + account },
      });
    },
  });
  const objects = new Map<string, Uint8Array>();
  const storage = createS3PrivateStorage({
    endpoint: "https://objects.example.test", region: "test-region", bucket: "fixture-private",
    accessKeyId: "fixture-access", secretAccessKey: "isolated-fixture-secret-key",
    fetchImpl: async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      assert.ok(path.startsWith("/fixture-private/"));
      assert.match(request.headers.get("authorization") ?? "", /^AWS4-HMAC-SHA256 /);
      if (request.method === "PUT") {
        assert.equal(request.headers.get("x-amz-server-side-encryption"), "AES256");
        objects.set(path, new Uint8Array(await request.arrayBuffer()));
        return new Response(null, { status: 200 });
      }
      if (request.method === "GET") {
        const bytes = objects.get(path);
        if (!bytes) return new Response(null, { status: 404 });
        return new Response(Buffer.from(bytes) as unknown as BodyInit);
      }
      throw new Error("unexpected storage operation");
    },
  });

  const directory = await mkdtemp(join(tmpdir(), "gatherlane-scan-"));
  const socketPath = join(directory, "clamd.sock");
  let scans = 0;
  const scannerServer = createServer({ allowHalfOpen: true }, socket => {
    const chunks: Buffer[] = [];
    socket.on("data", data => chunks.push(data));
    socket.on("end", () => {
      const wire = Buffer.concat(chunks);
      const prefix = Buffer.from("zINSTREAM\0");
      if (!wire.subarray(0, prefix.length).equals(prefix) || wire.length < prefix.length + 8) {
        socket.end("stream: invalid ERROR\0");
        return;
      }
      const length = wire.readUInt32BE(prefix.length);
      const bytes = wire.subarray(prefix.length + 4, prefix.length + 4 + length);
      scans++;
      socket.end(bytes.includes(Buffer.from("scanner-denied"))
        ? "stream: Fixture FOUND\0" : "stream: OK\0");
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      scannerServer.once("error", reject);
      scannerServer.listen(socketPath, resolve);
    });
    let deliveries = 0;
    const mail = createResendMailAdapter({
      apiKey: "re_isolated_fixture", from: "intake@example.test",
      fetchImpl: async (input, init) => {
        const request = new Request(input, init);
        assert.equal(request.url, "https://api.resend.com/emails");
        assert.ok(request.headers.get("idempotency-key"));
        const body = await request.json() as { to: string[]; text: string };
        assert.deepEqual(body.to, ["client@example.test"]);
        assert.ok(!body.text.includes("/api/public/"));
        deliveries++;
        return Response.json({ id: "fixture-send-" + deliveries });
      },
    });
    const route = createProductionIntakeRouter({
      pool, auth, storage, scanner: createClamAvScanner(socketPath), mail,
      allowPublicRequest: createPostgresPublicLimiter(pool),
    });
    function request(path: string, account?: "a" | "b", body?: unknown) {
      const headers = new Headers();
      if (account) headers.set("cookie", "session=fixture-" + account);
      if (body !== undefined) {
        headers.set("origin", fixtureOrigin);
        headers.set("content-type", "application/json");
      }
      return route(new Request(fixtureOrigin + path, {
        method: body === undefined ? "GET" : "POST", headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }));
    }

    assert.equal((await request("/api/admin/requests")).status, 401);
    const created = await request("/api/admin/requests", "a", {
      title: "Private fixture", clientLabel: "Isolated client",
      clientEmail: "client@example.test", linkLifetimeDays: 1,
      items: [{ label: "Private file", kind: "file" }],
    });
    assert.equal(created.status, 201);
    const entry = await created.json() as { id: string; token: string };
    const capability = "/api/public/" + entry.token;
    const opened = await request(capability);
    assert.equal(opened.status, 200);
    const { items } = await opened.json() as { items: { id: string }[] };
    const itemId = items[0]!.id;
    const submitFile = (contents: string) => request(capability + "/items/" + itemId + "/submit",
      undefined, { name: "fixture.txt", base64: Buffer.from(contents).toString("base64") });
    assert.equal((await submitFile("scanner-denied")).status, 422);
    assert.equal(objects.size, 0);
    assert.equal((await submitFile("private fixture bytes")).status, 200);
    assert.equal(scans, 2);
    assert.equal(objects.size, 1);
    const adminItem = "/api/admin/requests/" + entry.id + "/items/" + itemId;
    assert.equal((await request(adminItem + "/download", "b")).status, 404);
    const download = await request(adminItem + "/download", "a");
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "private fixture bytes");
    const key = Array.from(objects.keys())[0]!;
    objects.set(key, Buffer.from("changed bytes"));
    assert.equal((await request(adminItem + "/download", "a")).status, 503);
    assert.equal((await request(adminItem + "/review", "a", {
      revision: 1, decision: "approved",
    })).status, 200);

    const dispatch = () => request("/api/admin/notifications/dispatch", "a", { limit: 10 });
    assert.equal((await dispatch()).status, 200);
    assert.equal(deliveries, 2);
    assert.equal((await dispatch()).status, 200);
    assert.equal(deliveries, 2);
    const receipts = await admin.query(
      "SELECT count(*)::int AS count FROM delivery_outbox WHERE tenant_id=$1 AND provider_message_id LIKE 'fixture-send-%' AND state='sent'",
      [tenantA],
    );
    assert.equal(receipts.rows[0].count, 2);
    const legacy = await admin.query("SELECT state FROM delivery_outbox WHERE tenant_id=$1 AND idempotency_key='retry-key'", [tenantA]);
    assert.equal(legacy.rows[0]?.state, "pending");
    console.log("PASS: configured intake routes, isolated identity/storage/scanner/mail adapters and durable tenant transactions");
    if (process.env.GATHERLANE_BROWSER_BUILD_ORIGIN) {
      await checkIntakeBrowser(process.env.GATHERLANE_BROWSER_BUILD_ORIGIN, route);
      assert.equal(deliveries, 4);
    }
  } finally {
    await new Promise<void>(resolve => scannerServer.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}
