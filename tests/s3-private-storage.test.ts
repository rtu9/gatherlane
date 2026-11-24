import test from "node:test";
import assert from "node:assert/strict";
import { createS3PrivateStorage } from "../src/s3-private-storage.ts";
import { verifyPrivateUpload } from "../src/private-upload.ts";
const key="0edfb9fc-b33d-4b18-a25b-2bc079de6528/2c103570-bf19-4dc8-901e-fc21dfdd5220/6bff9d41-c5ae-4599-a481-48c46b67acb0/1922d089-6457-4b5f-a87f-844064e7f755";
const config = { endpoint:"https://s3.example.test",region:"ap-south-1",bucket:"private-intake-bucket",
  accessKeyId:"ACCESS_KEY_TEST",secretAccessKey:"signed-secret-key-that-is-long-enough",
  now:()=>new Date("2026-11-21T10:00:00.000Z") };
test("private upload sends a signed payload with mandatory encryption, no public ACL",async()=>{
  let urlText="";
  const store=createS3PrivateStorage({...config,fetchImpl:async(uri,init)=>{
    urlText=String(uri);
    const headers=new Headers(init?.headers);
    assert.equal(init?.method,"PUT");
    assert.equal(headers.get("x-amz-server-side-encryption"),"AES256");
    assert.equal(headers.get("x-amz-date"),"20261121T100000Z");
    assert.ok(headers.get("authorization")?.startsWith("AWS4-HMAC-SHA256 Credential="));
    assert.ok(headers.get("x-amz-content-sha256")?.length===64);
    assert.equal(headers.get("x-amz-acl"),null);
    assert.equal(urlText.includes(config.secretAccessKey),false);
    return new Response(null,{status:200});
  }});
  const file=await verifyPrivateUpload("brief.txt",new TextEncoder().encode("Document contents"),
    {scan:async()=>({verdict:"clean",engine:"test-scanner"})});
  await store.put(key,file);
  assert.equal(urlText,"https://s3.example.test/private-intake-bucket/"+key);
});
test("delete is separately signed and cannot accept traversal keys",async()=>{
  let count=0;
  const store=createS3PrivateStorage({...config,fetchImpl:async(_,init)=>{
    count++;assert.equal(init?.method,"DELETE");return new Response(null,{status:204});
  }});
  await assert.rejects(store.delete("../sneaky"),/invalid_private_object_key/);
  await store.delete(key);
  assert.equal(count,1);
});
test("storage must use TLS and valid credentials",()=>{
  assert.throws(()=>createS3PrivateStorage({...config,endpoint:"http://s3.example.test"}),
    /invalid_private_storage_endpoint/);
  assert.throws(()=>createS3PrivateStorage({...config,secretAccessKey:"x"}),
    /invalid_private_storage_configuration/);
});

test("authorized S3 download uses signed GET and returns bounded private bytes", async () => {
  const content = new TextEncoder().encode("A private client brief");
  const store = createS3PrivateStorage({ ...config, fetchImpl: async (_, init) => {
    assert.equal(init?.method, "GET");
    const signed = new Headers(init?.headers);
    assert.ok(signed.get("authorization")?.includes("SignedHeaders="));
    assert.equal(signed.get("x-amz-content-sha256")?.length, 64);
    return new Response(Buffer.from(content) as unknown as BodyInit, { status: 200 });
  }});
  assert.deepEqual(await store.get!(key), content);
});
test("private download rejects oversized remote responses", async () => {
  const store = createS3PrivateStorage({ ...config, fetchImpl: async () =>
    new Response(Buffer.alloc(1_000_001) as unknown as BodyInit, { status: 200 }) });
  await assert.rejects(store.get!(key), /private_storage_read_too_large/);
});

test("private storage enforces a bounded request deadline before headers", { timeout: 1000 }, async () => {
  let observed: AbortSignal | undefined;
  const storage = createS3PrivateStorage({
    ...config,timeoutMs:50,fetchImpl:async (_url,init) => {
      observed = init?.signal instanceof AbortSignal ? init.signal : undefined;
      assert.ok(observed);
      // Simulate an upstream service that honors AbortSignal but never replies.
      await new Promise<never>((_resolve,reject)=>{
        observed!.addEventListener("abort",()=>reject(
          new Error("request_aborted_by_timeout"),
        ),{once:true});
      });
      throw new Error("unreachable");
    },
  });
  // AbortSignal.timeout uses an unref'ed timer; the fixture has no live socket.
  const keepAlive = setInterval(() => {}, 100);
  try {
    await assert.rejects(storage.delete(key),/request_aborted_by_timeout/);
    assert.equal(observed?.aborted,true);
  } finally { clearInterval(keepAlive); }
});
test("invalid private storage timeouts fail before a network call",()=>{
  assert.throws(()=>createS3PrivateStorage({...config,timeoutMs:0}),
    /invalid_private_storage_timeout/);
  assert.throws(()=>createS3PrivateStorage({...config,timeoutMs:60000}),
    /invalid_private_storage_timeout/);
});

test("private storage rejects a response body stalled after headers", { timeout: 1000 }, async () => {
  let observed: AbortSignal | undefined;
  const storage = createS3PrivateStorage({ ...config, timeoutMs: 50, fetchImpl: async (_, init) => {
    observed = init?.signal instanceof AbortSignal ? init.signal : undefined;
    assert.ok(observed);
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
        observed!.addEventListener("abort", () => controller.error(new Error("stream_aborted_by_timeout")), { once: true });
      },
    }));
  }});
  const keepAlive = setInterval(() => {}, 100);
  try {
    await assert.rejects(storage.get!(key), /stream_aborted_by_timeout/);
    assert.equal(observed?.aborted, true);
  } finally { clearInterval(keepAlive); }
});

test("private storage cancels unread response bodies on rejection and non-read success", async () => {
  for (const status of [200, 403]) {
    let cancelled = false;
    const storage = createS3PrivateStorage({ ...config, fetchImpl: async () =>
      new Response(new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } }), { status }) });
    if (status === 200) await storage.delete(key);
    else await assert.rejects(storage.get!(key), /private_storage_operation_failed/);
    assert.equal(cancelled, true, `unread response body at status ${status}`);
  }
});

test("private storage cancels an oversized advertised response before reading", async () => {
  let cancelled = false;
  const storage = createS3PrivateStorage({ ...config, fetchImpl: async () =>
    new Response(new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } }), {
      headers: { "content-length": "1000001" },
    }) });
  await assert.rejects(storage.get!(key), /private_storage_read_too_large/);
  assert.equal(cancelled, true);
});
