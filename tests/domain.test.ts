import test from "node:test";
import assert from "node:assert/strict";
import { GatherlaneStore } from "../src/domain.ts";
import { handle } from "../src/api.ts";
import { body } from "../src/shared.ts";
const testKey = "secure-demo-key-for-tests-only-32-chars";
process.env.DEMO_ADMIN_KEY = testKey;
process.env.GATHERLANE_TEST_MODE = "true";
test("JSON body limit is enforced without trusting Content-Length", async () => {
  const request = new Request("http://localhost/", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": "2" },
    body: JSON.stringify({ value: "too long" }),
  });
  await assert.rejects(body(request, 8), { status: 413 });
  const wrongType = new Request("http://localhost/", {
    method: "POST",
    headers: { "content-type": "application/jsonp" },
    body: "{}",
  });
  await assert.rejects(body(wrongType), { status: 415 });
});
function create() {
  const s = new GatherlaneStore(),
    r = s.create({
      title: "Onboarding assets",
      client: "Northstar",
      items: [
        { label: "Logo", type: "file" },
        { label: "Copy", type: "text" },
        { label: "Site", type: "url" },
      ],
    });
  return { s, r };
}
test("request creates typed items and approve requires submitted revision", () => {
  const { s, r } = create();
  assert.equal(r.items.length, 3);
  assert.throws(() => s.review(r.id, r.items[1].id, "approved", ""), { status: 409 });
  const v = s.submit(r.token, r.items[1].id, { value: "Approved text" });
  assert.equal(v.status, "submitted");
  assert.throws(() => s.submit(r.token, r.items[1].id, { value: "Overwrite" }), { status: 409 });
  s.review(r.id, r.items[1].id, "approved", "");
  assert.equal(s.dashboard().stats.approved, 1);
});
test("reject, resubmit, approve and reminder dedup", () => {
  const { s, r } = create(),
    id = r.items[1].id;
  s.submit(r.token, id, { value: "Draft" });
  s.review(r.id, id, "rejected", "More detail");
  assert.equal(s.submit(r.token, id, { value: "Revised" }).revision, 2);
  s.remind(r.id);
  assert.throws(() => s.remind(r.id), { status: 409 });
  s.review(r.id, id, "approved", null);
  assert.ok(s.events.some((x) => x.event === "item.approved"));
});
test("link revocation and expiry deny access", () => {
  const { s, r } = create();
  r.expiresAt = "2000-01-01T00:00:00Z";
  assert.throws(() => s.public(r.token), { status: 410 });
  r.expiresAt = "2999-01-01T00:00:00Z";
  s.revoke(r.id);
  assert.throws(() => s.public(r.token), { status: 410 });
});
test("upload signature, extension and size validated", () => {
  const { s, r } = create(),
    id = r.items[0].id;
  assert.throws(() => s.submit(r.token, id, { name: "malware.exe", base64: "YQ==" }));
  assert.throws(() =>
    s.submit(r.token, id, { name: "fake.png", base64: Buffer.from("not png").toString("base64") }),
  );
  assert.equal(
    s.submit(r.token, id, { name: "note.txt", base64: Buffer.from("hello").toString("base64") })
      .status,
    "submitted",
  );
});
test("HTTP route handler has no public admin access", async () => {
  const r = await handle(new Request("http://localhost/api/admin/requests"));
  assert.equal(r.status, 401);
  const auth = await handle(
    new Request("http://localhost/api/admin/requests", {
      headers: { "x-demo-admin-key": testKey },
    }),
  );
  assert.equal(auth.status, 200);
  assert.equal((await auth.json()).stats.requests >= 0, true);
});
test("API creation and client submission work via Request/Response", async () => {
  const h = { "content-type": "application/json", "x-demo-admin-key": testKey };
  const c = await handle(
    new Request("http://localhost/api/admin/requests", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        title: "Contract assets",
        client: "Acme",
        items: [{ label: "Name", type: "text" }],
      }),
    }),
  );
  assert.equal(c.status, 201);
  const r = await c.json(),
    id = r.items[0].id;
  const sub = await handle(
    new Request("http://localhost/api/public/" + r.token + "/items/" + id + "/submit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "My text" }),
    }),
  );
  assert.equal(sub.status, 200);
  assert.equal((await sub.json()).status, "submitted");
});
test("origin, JSON type and malformed body rejected", async () => {
  const req = (headers: Record<string, string>, body = "{}") =>
    handle(new Request("http://localhost/api/admin/requests", { method: "POST", headers, body }));
  assert.equal(
    (await req({ origin: "https://evil.test", "content-type": "application/json" })).status,
    403,
  );
  assert.equal(
    (await req({ "content-type": "text/plain", "x-demo-admin-key": testKey })).status,
    415,
  );
  assert.equal(
    (await req({ "content-type": "application/json", "x-demo-admin-key": testKey }, "{bad")).status,
    400,
  );
});
test("production route guard fails closed", async () => {
  const old = process.env.NODE_ENV;
  Reflect.set(process.env, "NODE_ENV", "production");
  try {
    assert.equal((await handle(new Request("http://localhost/api/health"))).status, 503);
  } finally {
    if (old === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Reflect.set(process.env, "NODE_ENV", old);
  }
});

test("demo routes require explicit test mode outside production", async () => {
  const old = process.env.GATHERLANE_TEST_MODE;
  delete process.env.GATHERLANE_TEST_MODE;
  try {
    assert.equal((await handle(new Request("http://localhost/api/health"))).status, 503);
  } finally {
    if (old !== undefined) process.env.GATHERLANE_TEST_MODE = old;
  }
});

test("invalid client URL returns a client error, not internal 500", async () => {
  const s = new GatherlaneStore(),
    r = s.create({
      title: "URL request",
      client: "Company",
      items: [{ label: "Site", type: "url" }],
    });
  assert.throws(() => s.submit(r.token, r.items[0].id, { value: "not-url" }), { status: 400 });
  const created = await handle(
    new Request("http://localhost/api/admin/requests", {
      method: "POST",
      headers: { "x-demo-admin-key": testKey, "content-type": "application/json" },
      body: JSON.stringify({
        title: "URL request",
        client: "Company",
        items: [{ label: "Site", type: "url" }],
      }),
    }),
  );
  const data = await created.json();
  const response = await handle(
    new Request(
      "http://localhost/api/public/" + data.token + "/items/" + data.items[0].id + "/submit",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "not-url" }),
      },
    ),
  );
  assert.equal(response.status, 400);
});
