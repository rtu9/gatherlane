import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClamAvScanner } from "../src/clamav.ts";
test("local clamd INSTREAM framing returns a clean result",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"clamav-test-"));
  const socketPath=join(dir,"clamd.sock");
  let data=Buffer.alloc(0);
  const server=createServer(socket=>{
    socket.on("data",part=>{
      data=Buffer.concat([data,part]);
      if(data.length>=11+4+4){
        // zINSTREAM\0 + length + payload + terminal frame
        const command=Buffer.from("zINSTREAM\0");
        if(data.subarray(0,command.length).equals(command)){
          const length=data.readUInt32BE(command.length);
          if(data.length>=command.length+4+length+4){
            socket.end(Buffer.from("stream: OK\0"));
          }
        }
      }
    });
  });
  try{
    await new Promise<void>((resolve,reject)=>{
      server.listen(socketPath,()=>resolve());server.once("error",reject);
    });
    const result=await createClamAvScanner(socketPath).scan(new TextEncoder().encode("safe"));
    assert.deepEqual(result,{verdict:"clean",engine:"clamav"});
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(dir,{recursive:true,force:true});}
});
test("clamd unsupported path and configuration fail before scanning",()=>{
  assert.throws(()=>createClamAvScanner("tcp://scanner.local"),/invalid_clamav_configuration/);
});
