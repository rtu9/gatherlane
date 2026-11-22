import test from "node:test";
import assert from "node:assert/strict";
import {
  queueExpiredPrivateFiles,claimPrivateFilePurges,acknowledgePrivatePurge,
  executeTenantFileRetention,
} from "../src/private-retention.ts";
import type { TenantScope,BetterAuthIdentity } from "../src/better-auth-tenant.ts";

const tenant="0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const submission="6bff9d41-c5ae-4599-a481-48c46b67acb0";
const jobId="2c103570-bf19-4dc8-901e-fc21dfdd5220";
const key=tenant+"/2c103570-bf19-4dc8-901e-fc21dfdd5220/"+submission+"/"+jobId;
const scope:TenantScope={tenantId:tenant,authUserId:"owner",role:"owner"};
const identity:BetterAuthIdentity={authenticated:true,source:"better-auth",tenantId:tenant,authUserId:"owner"};
function fake(options:{pending?:boolean,conflict?:boolean}={}){
 const calls:string[]=[];
 let claims=0;
 const pool={async connect(){return {
   async query(sql:string){
     calls.push(sql);
     if(sql.includes("tenant_auth_members"))return {rows:[{role:"owner"}]};
     if(sql.includes("INSERT INTO private_retention_jobs"))return {rows:[{id:jobId}]};
     if(sql.includes("UPDATE private_retention_jobs AS j")){
       if(claims++>0)return {rows:[]};
       return {rows:options.pending===false?[]:[{id:jobId,submission_id:submission,object_key:key,attempts:1}]};
     }
     if(sql.includes("RETURNING id"))return {rows:options.conflict?[]:[{id:jobId}]};
     return {rows:[]};
   },release(){calls.push("RELEASE");},
 };}};
 return {pool,calls};
}
test("owner explicitly queues old file submissions without deleting objects",async()=>{
 const f=fake();
 const c=await f.pool.connect();
 assert.equal(await queueExpiredPrivateFiles(c,scope,90),1);
 assert.ok(f.calls.some(x=>x.includes("s.submitted_at < now()")));
 assert.ok(!f.calls.some(x=>x.includes("DELETE FROM")));
 await assert.rejects(queueExpiredPrivateFiles(c,{...scope,role:"viewer"},90),/tenant_role_forbidden/);
 await assert.rejects(queueExpiredPrivateFiles(c,scope,1),/invalid_retention_policy/);
});
test("bounded lease claims are tenant-scoped and never requeue uncertain deletes",async()=>{
 const f=fake();const c=await f.pool.connect();
 const jobs=await claimPrivateFilePurges(c,scope,5);
 assert.equal(jobs.length,1);
 assert.ok(f.calls.some(x=>x.includes("FOR UPDATE SKIP LOCKED")));
 assert.ok(f.calls.some(x=>x.includes("state='pending'")));
});
test("remote deletion occurs after claim commit, then metadata and audit commit",async()=>{
 const f=fake();let deletes=0;
 const result=await executeTenantFileRetention(f.pool,identity,{
  async put(){},async delete(objectKey){
   deletes++;assert.equal(objectKey,key);
   assert.equal(f.calls.filter(x=>x==="COMMIT").length,1);
  },
 },1);
 assert.deepEqual(result,{purged:1,uncertain:0});
 assert.equal(deletes,1);
 assert.ok(f.calls.some(x=>x.includes("UPDATE intake_submissions SET purged_at=now()")));
 assert.ok(f.calls.some(x=>x.includes("file.retention_purged")));
 assert.equal(f.calls.filter(x=>x==="COMMIT").length,2);
});
test("storage delete uncertainty never marks file purged",async()=>{
 const f=fake();let deletes=0;
 const result=await executeTenantFileRetention(f.pool,identity,{
  async put(){},async delete(){deletes++;throw Error("network error");},
 });
 assert.deepEqual(result,{purged:0,uncertain:1});
 assert.equal(deletes,1);
 assert.ok(!f.calls.some(x=>x.includes("UPDATE intake_submissions SET purged_at")));
});
test("purge receipt conflicts are rejected",async()=>{
 const f=fake({conflict:true});const c=await f.pool.connect();
 await assert.rejects(acknowledgePrivatePurge(c,scope,{
   id:jobId,submission_id:submission,object_key:key,attempts:1,
 }),/retention_state_conflict/);
});

test("manual purge resolution requires owner, valid evidence, and a matching lease",async()=>{
 const {confirmUncertainPrivatePurge}=await import("../src/private-retention.ts");
 const f=fake();
 const c=await f.pool.connect();
 await assert.rejects(confirmUncertainPrivatePurge(
   c,{...scope,role:"viewer"},jobId,1,"provider receipt 12345",
 ),/tenant_role_forbidden/);
 await assert.rejects(confirmUncertainPrivatePurge(
   c,scope,jobId,1,"bad",
 ),/invalid_retention_confirmation/);
 assert.ok(!f.calls.some(x=>x.includes("SELECT id,submission_id,object_key")));
});
