import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresPublicLimiter } from "../src/public-rate-limit.ts";
function fake() {
  let hits = 0;
  let releases = 0;
  const q: Array<{ sql: string; values?: unknown[] }> = [];
  const pool = { async connect() { return {
    async query(sql: string, values?: unknown[]) {
      q.push({sql,values});
      hits++;
      return { rows: hits <= (values?.[2] as number) ? [{ request_count: hits }] : [] };
    },
    release() { releases++; },
  }; } };
  return { pool,q,releases:()=>releases };
}
test("two GETs may pass a shared SQL limit; third fails", async () => {
  const f=fake();
  const limiter=createPostgresPublicLimiter(f.pool, {getPerMinute:2,postPerMinute:1});
  const input={capabilityHash:"a".repeat(64),method:"GET",request:new Request("https://a.test/")};
  assert.equal(await limiter(input),true);
  assert.equal(await limiter(input),true);
  assert.equal(await limiter(input),false);
  assert.equal(f.releases(),3);
  assert.ok(f.q[0]!.sql.includes("ON CONFLICT"));
  assert.ok(f.q[0]!.sql.includes("WHERE public_rate_windows.request_count < $3"));
  assert.equal((f.q[0]!.values?.[0] as Buffer).byteLength,32);
  assert.ok(!JSON.stringify(f.q[0]!.values).includes(input.capabilityHash));
});
test("malformed capability key or method never acquires connection",async()=>{
  const f=fake(), limiter=createPostgresPublicLimiter(f.pool);
  assert.equal(await limiter({capabilityHash:"x",method:"GET",request:new Request("https://a.test")}),false);
  assert.equal(await limiter({capabilityHash:"a".repeat(64),method:"TRACE",request:new Request("https://a.test")}),false);
  assert.equal(f.q.length,0);
});
test("invalid limit policy fails at construction",()=>{
  assert.throws(()=>createPostgresPublicLimiter(fake().pool,{getPerMinute:0,postPerMinute:1}),/invalid_rate_limit_policy/);
});
