import test from 'node:test';import assert from 'node:assert/strict';
process.env.PORT='0';const {app}=await import('../src/server.mjs');
test('HTTP headers, origin and request limits',async()=>{
 const a=await app.listen(),base='http://127.0.0.1:'+a.port;
 try{
  const h=await fetch(base+'/healthz');assert.equal(h.headers.get('x-frame-options'),'DENY');assert.equal(h.headers.get('cache-control'),'no-store');assert.equal(h.headers.get('cross-origin-resource-policy'),'same-origin');
  const evil=await fetch(base+'/api/admin/requests',{method:'POST',headers:{origin:'https://attacker.test','content-type':'application/json','x-demo-admin-key':'local-dev-key'},body:'{}'});assert.equal(evil.status,403);
  const bad=await fetch(base+'/api/admin/requests',{method:'POST',headers:{'content-type':'text/plain','x-demo-admin-key':'local-dev-key'},body:'{}'});assert.equal(bad.status,415);
  const big=await fetch(base+'/api/admin/requests',{method:'POST',headers:{'content-type':'application/json','x-demo-admin-key':'local-dev-key'},body:JSON.stringify({x:'a'.repeat(2200001)})});assert.equal(big.status,413);
  assert.equal((await fetch(base+'/.env')).status,404);
 }finally{await new Promise(resolve=>app.server.close(resolve))}
});
