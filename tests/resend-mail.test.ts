import test from "node:test";
import assert from "node:assert/strict";
import { createResendMailAdapter } from "../src/resend-mail.ts";
test("approved sender posts plain-text notification with an idempotency key",async()=>{
  let requests=0;
  const mail=createResendMailAdapter({
    apiKey:"re_test_key_not_a_real_secret",from:"notify@example.test",
    fetchImpl:async(url,init)=>{
      requests++;
      assert.equal(String(url),"https://api.resend.com/emails");
      assert.equal(new Headers(init?.headers).get("idempotency-key"),"intake:abc-def123");
      const payload=JSON.parse(String(init?.body));
      assert.equal(payload.to[0],"client@example.test");
      assert.equal(payload.html,undefined);
      return new Response(JSON.stringify({id:"provider-id-123"}),{status:200});
    },
  });
  const result=await mail.send({
    to:"client@example.test",subject:"Submission status",text:"Your submission was reviewed",
    idempotencyKey:"intake:abc-def123",
  });
  assert.deepEqual(result,{providerId:"provider-id-123"});
  assert.equal(requests,1);
});
test("provider error is always uncertain and never leaks response body",async()=>{
  const mail=createResendMailAdapter({
    apiKey:"re_test_key_not_a_real_secret",from:"notify@example.test",
    fetchImpl:async()=>new Response("secret-provider-data",{status:429}),
  });
  await assert.rejects(mail.send({
    to:"client@example.test",subject:"Status",text:"Status changed",
    idempotencyKey:"intake:abc-def123",
  }),error=>error instanceof Error && error.message==="notification_send_uncertain");
});
