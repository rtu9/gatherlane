import path from 'node:path';import {fileURLToPath} from 'node:url';import {createApp,parseBody,reply,assert} from './http.mjs';import {GatherlaneStore} from './domain.mjs';
const store=new GatherlaneStore(),key=process.env.DEMO_ADMIN_KEY||'local-dev-key';
function admin(req){assert(req.headers['x-demo-admin-key']===key,'Local demo key required',401)}
async function route(req,res,url){const p=url.pathname,m=req.method;let a;
 if(p==='/api/admin/requests'&&m==='GET'){admin(req);return reply(res,200,{requests:store.requests.map(r=>({...r,items:r.items.map(i=>({...i,submissions:i.submissions.map(({content,...meta})=>meta)}))})),metrics:store.metrics()})}
 if(p==='/api/admin/requests'&&m==='POST'){admin(req);return reply(res,201,store.create(await parseBody(req)))}
 if(p==='/api/admin/audit'&&m==='GET'){admin(req);return reply(res,200,{events:store.audit})}
 if(p==='/api/admin/reminders'&&m==='GET'){admin(req);return reply(res,200,{reminders:store.reminders})}
 a=p.match(/^\/api\/admin\/requests\/([^/]+)\/revoke$/);if(a&&m==='POST'){admin(req);return reply(res,200,store.revoke(a[1]))}
 a=p.match(/^\/api\/admin\/requests\/([^/]+)\/remind$/);if(a&&m==='POST'){admin(req);return reply(res,200,store.remind(a[1]))}
 a=p.match(/^\/api\/admin\/requests\/([^/]+)\/items\/([^/]+)\/review$/);if(a&&m==='POST'){admin(req);const b=await parseBody(req);return reply(res,200,store.review(a[1],a[2],b.status,b.note))}
 a=p.match(/^\/api\/public\/([^/]+)$/);if(a&&m==='GET')return reply(res,200,store.public(a[1]));
 a=p.match(/^\/api\/public\/([^/]+)\/items\/([^/]+)\/submit$/);if(a&&m==='POST')return reply(res,200,store.submit(a[1],a[2],await parseBody(req)));
 return reply(res,404,{error:'Unknown route'})}
const app=createApp({root:path.dirname(path.dirname(fileURLToPath(import.meta.url))),route,port:Number(process.env.PORT||3000)});if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))app.listen().then(a=>console.log('Gatherlane demo port '+a.port));export {app,store};
