import test from 'node:test';import assert from 'node:assert/strict';
process.env.PORT='0';
const {app}=await import('../src/server.mjs');
test('HTTP intake and approval lifecycle',async()=>{
 const addr=await app.listen(),base='http://127.0.0.1:'+addr.port;
 const auth={'x-demo-admin-key':'local-dev-key','content-type':'application/json'};
 const post=async(path,body,headers=auth)=>{const r=await fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});return {code:r.status,data:await r.json()}};
 try{
  assert.equal((await fetch(base+'/healthz')).status,200);
  const created=await post('/api/admin/requests',{title:'Client materials',client:'Northstar',items:[{label:'Website copy',type:'text'}]});
  assert.equal(created.code,201);
  const r=created.data,i=r.items[0];
  assert.equal((await fetch(base+'/api/admin/requests')).status,401);
  assert.equal((await fetch(base+'/api/public/'+r.token)).status,200);
  const sub=await post('/api/public/'+r.token+'/items/'+i.id+'/submit',{value:'Approved copy'},{'content-type':'application/json'});
  assert.equal(sub.data.status,'submitted');
  const done=await post('/api/admin/requests/'+r.id+'/items/'+i.id+'/review',{status:'approved'});
  assert.equal(done.data.status,'approved');
  const admin=await fetch(base+'/api/admin/requests',{headers:auth});
  assert.equal((await admin.json()).metrics.approved,1);
 }finally{await new Promise(done=>app.server.close(done))}
});
