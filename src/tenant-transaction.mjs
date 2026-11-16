// Database boundary. Never call with a browser-supplied tenant ID.
// The caller must receive its principal from the finalized AV identity adapter.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function assertVerifiedPrincipal(principal){
 if(!principal||principal.authenticated!==true||principal.source!=='AV'||typeof principal.subject!=='string'||!principal.subject||!uuid.test(principal.tenantId))throw Error('Verified AV tenant principal required');
 return principal;
}
export async function withTenantTransaction(pool,principal,operation){
 assertVerifiedPrincipal(principal);
 if(typeof operation!=='function')throw TypeError('Transaction callback required');
 const client=await pool.connect();let began=false;
 try{
  await client.query('BEGIN');began=true;
  await client.query("SELECT set_config('app.tenant_id',$1,true)",[principal.tenantId]);
  const value=await operation(client);
  await client.query('COMMIT');began=false;return value;
 }catch(error){if(began){try{await client.query('ROLLBACK')}catch{}}throw error}
 finally{client.release()}
}
