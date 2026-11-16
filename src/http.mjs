import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
export class ApiError extends Error { constructor(status,message){super(message);this.status=status} }
export function assert(ok,msg,status=400){if(!ok)throw new ApiError(status,msg)}
export function text(v,max=120){return typeof v==='string'?v.trim().slice(0,max):''}
const securityHeaders={'cache-control':'no-store','x-content-type-options':'nosniff','x-frame-options':'DENY','referrer-policy':'no-referrer','cross-origin-resource-policy':'same-origin','permissions-policy':'camera=(), microphone=(), geolocation=()'};
export function reply(res,status,value,headers={}){const body=typeof value==='string'?value:JSON.stringify(value);res.writeHead(status,{...securityHeaders,'content-type':typeof value==='string'?'text/plain; charset=utf-8':'application/json; charset=utf-8',...headers});res.end(body)}
export function parseBody(req,limit=2200000){return new Promise((resolve,reject)=>{
 const contentType=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
 if(contentType!=='application/json'){req.resume();reject(new ApiError(415,'Expected application/json'));return}
 if(Number(req.headers['content-length'])>limit){req.resume();reject(new ApiError(413,'Payload too large'));return}
 let size=0,parts=[],settled=false;const rejectOnce=e=>{if(!settled){settled=true;reject(e)}};
 req.on('data',b=>{size+=b.length;if(size>limit){parts=[];req.pause();rejectOnce(new ApiError(413,'Payload too large'));req.resume();return}if(!settled)parts.push(b)});
 req.on('end',()=>{if(settled)return;try{const v=JSON.parse(Buffer.concat(parts).toString('utf8')||'{}');assert(v&&typeof v==='object'&&!Array.isArray(v),'Expected JSON object');settled=true;resolve(v)}catch{rejectOnce(new ApiError(400,'Invalid JSON body'))}});
 req.on('error',rejectOnce);req.on('aborted',()=>rejectOnce(new ApiError(400,'Request aborted')))
})}
export function createApp({root,route,port=3000}){
 if(process.env.NODE_ENV==='production')throw Error('Refusing production: AV, PostgreSQL, object storage and trusted sessions not implemented');
 const dir=path.join(root,'public'),hits=new Map();
 const server=http.createServer(async(req,res)=>{
  let url;try{url=new URL(req.url,'http://localhost')}catch{return reply(res,400,{error:'Invalid URL'})}
  try{
   const host=String(req.headers.host||'');
   if(req.method!=='GET'&&req.method!=='HEAD'&&req.headers.origin){const source=new URL(String(req.headers.origin));assert(source.host===host&&['http:','https:'].includes(source.protocol),'Cross-origin request blocked',403)}
   const ip=req.socket.remoteAddress||'unknown',now=Date.now(),x=hits.get(ip)||{since:now,count:0};
   if(now-x.since>60000){x.since=now;x.count=0}x.count++;hits.set(ip,x);
   if(hits.size>10000)hits.clear();assert(x.count<=600,'Local demo rate limit exceeded',429);
   if(url.pathname==='/healthz')return reply(res,200,{ok:true,mode:'prototype',persisted:false});
   if(url.pathname.startsWith('/api/'))return await route(req,res,url);
   const page=url.pathname.startsWith('/request/')?'client.html':url.pathname.startsWith('/approve/')?'approve.html':'index.html';
   const allowed=['/','/index.html','/client.html','/approve.html'].includes(url.pathname)||url.pathname.startsWith('/request/')||url.pathname.startsWith('/approve/');
   if(!allowed)return reply(res,404,{error:'Not found'});
   res.writeHead(200,{...securityHeaders,'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'self'; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'"});
   const file=fs.createReadStream(path.join(dir,page));file.on('error',()=>res.destroy());file.pipe(res);
  }catch(e){if(!res.headersSent)reply(res,e.status||500,{error:e.status?e.message:'Internal server error'});if(!e.status&&process.env.DEBUG==='1')console.error(e)}
 });
 server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=5000;server.maxHeadersCount=80;
 return {server,listen:()=>{const host=process.env.BIND_HOST||'127.0.0.1';if(!['127.0.0.1','::1','localhost'].includes(host)){assert(process.env.DEMO_ALLOW_REMOTE==='1'&&String(process.env.DEMO_ADMIN_KEY||'').length>=32,'Remote demo binding requires explicit opt-in and a strong key',403)}return new Promise((resolve,reject)=>{const onError=e=>{server.off('error',onError);reject(e)};server.once('error',onError);server.listen(port,host,()=>{server.off('error',onError);resolve(server.address())})})}}
}
