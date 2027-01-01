import {bodyLimit} from 'hono/body-limit';
import {Hono} from 'hono';import {getCookie} from 'hono/cookie';import type {AuthOptions} from '../auth/http.ts';import type {Database} from '../db/port.ts';import {issuePaper,assignPaperReviewers} from './manifest.ts';import {printHtml} from './templates.ts';import {recordPaperScan} from './scan-store.ts';import {readPaperReview,submitPaperReview,commitPaperReview} from './review.ts';import type {Raster} from './scanner.ts';
export interface PaperRuntime{db:Database;authority:'LOCAL';syntheticOnly:true;key:CryptoKey;originals:{put(hash:string,img:Raster):Promise<void>;get(hash:string):Promise<Raster|null>}}
export function paperRoutes(options:AuthOptions,runtime:PaperRuntime){
 if(runtime.syntheticOnly!==true||runtime.authority!=='LOCAL')throw Error('PAPER_RUNTIME_NOT_ACCEPTED');
 const app=new Hono(),cookie=options.secureCookies?'__Host-sncms_session':'sncms_dev_session';
 app.use('*',bodyLimit({maxSize:24_000_000,onError:c=>c.json({error:'REQUEST_TOO_LARGE'},413)}));
 app.get('/tasks/:taskId',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);try{return c.json(await readPaperReview(runtime.db,p,c.req.param('taskId'),runtime.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/tasks/:taskId/original/:scanId',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);try{const r=await readPaperReview(runtime.db,p,c.req.param('taskId'),runtime.authority),s=r.scans.find(s=>s.id===c.req.param('scanId'));if(!s)return c.json({error:'NOT_FOUND'},404);const img=await runtime.originals.get(s.scanHash);if(!img)return c.json({error:'ORIGINAL_MISSING'},404);return new Response(img.rgba as Uint8ClampedArray<ArrayBuffer>,{headers:{'Content-Type':'application/octet-stream','X-Scan-Width':String(img.width),'X-Scan-Height':String(img.height),'Cache-Control':'no-store'}})}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/tasks/:taskId/:action',async c=>{
  const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  if(c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);
  const task=c.req.param('taskId'),action=c.req.param('action');
  try{
   if(action==='scan'){const width=Number(c.req.header('X-Scan-Width')),height=Number(c.req.header('X-Scan-Height')),qr=c.req.header('X-Paper-QR')??'';if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<500||height<600||width*height>6_000_000||c.req.header('Content-Type')!=='application/octet-stream')return c.json({error:'INVALID_SCAN'},400);
    const declared=c.req.header('Content-Length');if(declared!==undefined&&Number(declared)!==width*height*4)return c.json({error:'INVALID_SCAN'},400);const buffer=await c.req.arrayBuffer();if(buffer.byteLength!==width*height*4)return c.json({error:'INVALID_SCAN'},400);const img={width,height,rgba:new Uint8ClampedArray(buffer)},r=await recordPaperScan(runtime.db,p,task,img,qr,'local_scan',runtime.authority,runtime.key);await runtime.originals.put(r.scanHash,img);return c.json(r,201);}
   if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);const raw=await c.req.text();if(raw.length>260000)return c.json({error:'INVALID_REQUEST'},400);const v=JSON.parse(raw) as Record<string,unknown>;
   const hasOriginal=async(s:{scan_hash:string})=>!!await runtime.originals.get(s.scan_hash);
   if(action==='issue'&&typeof v.attemptId==='string'&&typeof v.assignmentId==='string'&&Number.isSafeInteger(v.expectedPrintRevision)){const packet=await issuePaper(runtime.db,p,task,v.attemptId,v.assignmentId,v.expectedPrintRevision as number,runtime.authority,runtime.key);return c.json({...packet,html:await printHtml(packet.pages)},201)}
   if(action==='assign-reviewers'&&typeof v.manifestId==='string'&&Array.isArray(v.userIds)&&v.userIds.every(x=>typeof x==='string'))return c.json(await assignPaperReviewers(runtime.db,p,task,v.manifestId,v.userIds as string[],runtime.authority),201);
   if(action==='review'&&Number.isSafeInteger(v.expectedRevision)&&Array.isArray(v.scanIds)&&v.scanIds.every(x=>typeof x==='string')&&v.originalVerified===true&&typeof v.reasonCode==='string')return c.json(await submitPaperReview(runtime.db,p,task,{expectedRevision:v.expectedRevision as number,scanIds:v.scanIds as string[],payload:v.payload,originalVerified:true,reasonCode:v.reasonCode},runtime.authority,hasOriginal),201);
   if(action==='commit'&&Object.keys(v).length===0)return c.json(await commitPaperReview(runtime.db,p,task,runtime.authority,hasOriginal),201);
   return c.json({error:'INVALID_REQUEST'},400);
  }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'PAPER_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });return app;
}
