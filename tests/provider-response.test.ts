import test from "node:test";
import assert from "node:assert/strict";
import { createRemoteBetterAuthPort } from "../src/better-auth-http.ts";
import { createResendMailAdapter } from "../src/resend-mail.ts";

const headers = new Headers({ cookie: "better-auth.session=opaque" });
const input = { to: "client@example.test", subject: "Status", text: "Status changed", idempotencyKey: "intake:abc-def123" };
function upstream(chunks: Uint8Array[], status = 200, length?: string) {
  let cancelled = false;
  let reads = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const response = new Response(body, { status, headers: {
    "content-type": "application/json", ...(length === undefined ? {} : { "content-length": length }),
  } });
  return { response, cancelled: () => cancelled, reads: () => reads };
}
const auth = (fetchImpl: typeof fetch) => createRemoteBetterAuthPort({ origin: "https://identity.example.test", fetchImpl });
const mail = (fetchImpl: typeof fetch) => createResendMailAdapter({ apiKey: "re_test_key_not_a_real_secret", from: "notify@example.test", fetchImpl });
const bytes = (s: string) => new TextEncoder().encode(s);

test("auth rejects chunked oversized UTF-8 before reading the remainder", async () => {
  const r = upstream([bytes('"' + 'é'.repeat(4096)), bytes('"'), bytes(' ')]);
  await assert.rejects(auth(async () => r.response).api.getSession({ headers }), /better_auth_invalid_response/);
  assert.equal(r.cancelled(), true);
  assert.equal(r.reads(), 1);
});
test("auth cancels rejected bodies including unauthorized and oversized declared content", async () => {
  for (const [status, length] of [[401, undefined], [403, undefined], [503, undefined], [200, "8193"]] as const) {
    const r = upstream([bytes("{}")], status, length);
    const operation = auth(async () => r.response).api.getSession({ headers });
    if (status === 401 || status === 403) assert.equal(await operation, null);
    else await assert.rejects(operation, /better_auth_(invalid_response|service_unavailable)/);
    assert.equal(r.cancelled(), true);
    assert.equal(r.reads(), 0);
  }
});
test("notification rejects oversized successful response and does not read remaining chunks", async () => {
  const r = upstream([bytes('{"id":"receipt-123","extra":"' + 'x'.repeat(8192)), bytes('"}')]);
  await assert.rejects(mail(async () => r.response).send(input), /notification_send_uncertain/);
  assert.equal(r.cancelled(), true);
  assert.equal(r.reads(), 1);
});
test("notification rejects error or advertised oversized response without reading it", async () => {
  for (const [status, length] of [[429, undefined], [200, "8193"]] as const) {
    const r = upstream([bytes('{"id":"receipt-123"}')], status, length);
    await assert.rejects(mail(async () => r.response).send(input), /notification_send_uncertain/);
    assert.equal(r.cancelled(), true);
    assert.equal(r.reads(), 0);
  }
});
test("split UTF-8 identity JSON remains readable; receipt is preserved", async () => {
  const data = bytes(JSON.stringify({ user: { id: "é" }, session: { id: "s" } }));
  const split = data.indexOf(0xc3) + 1;
  const a = upstream([data.slice(0, split), data.slice(split)]);
  assert.deepEqual(await auth(async () => a.response).api.getSession({ headers }), { user: { id: "é" }, session: { id: "s" } });
  const r = upstream([bytes('{"id":"receipt-123"}')]);
  assert.deepEqual(await mail(async () => r.response).send(input), { providerId: "receipt-123" });
  assert.equal(a.cancelled(), false);
  assert.equal(r.cancelled(), false);
});
test("notification rejects invalid timeout settings at construction", () => {
  for (const timeoutMs of [NaN, Infinity, 0, -1, 30001, 100.5]) {
    assert.throws(() => createResendMailAdapter({ apiKey: "re_test_key_not_a_real_secret", from: "notify@example.test", timeoutMs }), /invalid_notification_timeout/);
  }
});
