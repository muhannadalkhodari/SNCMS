import {Hono} from 'hono';
import {getCookie} from 'hono/cookie';
import type {AuthOptions} from '../auth/http.ts';
import type {Database} from '../db/port.ts';
import {stmt} from '../db/port.ts';
import {permits} from '../access/policy.ts';
import {previewForm1,stageForm1,type Form1Config,type Snapshot} from './form1.ts';
import {previewForm2,stageForm2,type Form2Config} from './form2.ts';
import {recordPayment,recordManualContact,type PaymentStatus,type ContactKind} from './payment.ts';
import {keyedDigest,type ImportKeys} from './crypto.ts';
export interface RegistrationRuntime { db:Database;keys:ImportKeys;form1:Form1Config;form2:Form2Config;syntheticOnly:true;requirePrivateReceipt?:boolean }
/** Explicitly synthetic development runtime; no authentic Google data or production import through this route. */
export function registrationRoutes(auth:AuthOptions,runtime:RegistrationRuntime){
 const app=new Hono();
 const cookie=auth.secureCookies?'__Host-sncms_session':'sncms_dev_session';
 let staging=false;
 const principal=(token:string|undefined)=>token?auth.service.authenticate(token):Promise.resolve(null);
 app.get('/teams',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  const season=c.req.query('season');if(!season||!/^[A-Za-z0-9_-]{1,80}$/.test(season))return c.json({error:'INVALID_REQUEST'},400);
  const categories=await runtime.db.query<{id:string;code:string}>(stmt('SELECT id,code FROM category WHERE season_id=? ORDER BY code',season));
  const teams=[];
  for(const cat of categories){
   const scope={seasonId:season,categoryId:cat.id};
   const canRegister=await permits(runtime.db,p,'registration.write',scope),canFinance=await permits(runtime.db,p,'finance.review',scope);
   if(!await permits(runtime.db,p,'registration.read',scope)&&!await permits(runtime.db,p,'registration.review',scope)&&!await permits(runtime.db,p,'finance.status',scope)&&!canFinance)continue;
   const records=await runtime.db.query(stmt(`SELECT t.id,t.team_code,COALESCE(t.final_name,t.initial_name) team_name,c.code category,t.registration_status,t.roster_status,t.expected_size,t.revision,
    COALESCE((SELECT status FROM payment p WHERE p.team_id=t.id ORDER BY p.review_revision DESC LIMIT 1),'PENDING') payment_status,
    COALESCE((SELECT review_revision FROM payment p WHERE p.team_id=t.id ORDER BY p.review_revision DESC LIMIT 1),0) payment_revision,
    (SELECT state FROM roster_submission rs WHERE rs.team_id=t.id AND rs.state IN('SUBMITTED','REVIEW','ACCEPTED') LIMIT 1) roster_submission_status
    FROM team t JOIN category c ON c.id=t.category_id AND c.season_id=t.season_id WHERE t.season_id=? AND t.category_id=? ORDER BY t.team_code LIMIT 500`,season,cat.id));teams.push(...records.map(r=>({...r,canRegister,canFinance})));
  }
  return c.json({teams});
 });
 app.get('/runs',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  const season=c.req.query('season');if(!season||!await permits(runtime.db,p,'registration.write',{seasonId:season}))return c.json({error:'NOT_FOUND'},404);
  const runs=await runtime.db.query(stmt('SELECT r.id,r.source_kind,r.status,r.row_count,r.created_at,c.state checkpoint,c.total_batches,c.committed_batches FROM import_run r LEFT JOIN import_checkpoint c ON c.run_id=r.id WHERE r.season_id=? ORDER BY r.created_at DESC,r.id LIMIT 50',season));
  return c.json({runs});
 });
 app.post('/teams/:id/:action',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  if(c.req.header('Origin')!==auth.origin||!runtime.syntheticOnly)return c.json({error:'FORBIDDEN'},403);
  if(!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  const raw=await c.req.text();if(raw.length>4000)return c.json({error:'INVALID_REQUEST'},400);
  let body:unknown;try{body=JSON.parse(raw)}catch{return c.json({error:'INVALID_REQUEST'},400)}
  if(!body||typeof body!=='object')return c.json({error:'INVALID_REQUEST'},400);
  const b=body as Record<string,unknown>,teamId=c.req.param('id'),action=c.req.param('action');
  if(typeof b.epochId!=='string')return c.json({error:'INVALID_REQUEST'},400);
  try{
    if(action==='payment'){
     if(runtime.requirePrivateReceipt&&b.status==='CONFIRMED')return c.json({error:'USE_PRODUCT_RECEIPT'},409);
     if(typeof b.expectedRevision!=='number'||!Number.isSafeInteger(b.expectedRevision)||typeof b.status!=='string'||typeof b.reasonCode!=='string'||(b.amountMinor!==null&&typeof b.amountMinor!=='number')||(b.currency!==null&&typeof b.currency!=='string')||(b.evidenceRef!==null&&typeof b.evidenceRef!=='string'))return c.json({error:'INVALID_REQUEST'},400);
     return c.json(await recordPayment(runtime.db,p,{teamId,epochId:b.epochId,expectedRevision:b.expectedRevision,status:b.status as PaymentStatus,amountMinor:b.amountMinor as number|null,currency:b.currency as string|null,evidenceRef:b.evidenceRef as string|null,reasonCode:b.reasonCode}));
    }
    if(action==='contact'){
     if(typeof b.kind!=='string'||typeof b.channel!=='string'||typeof b.occurredAt!=='string')return c.json({error:'INVALID_REQUEST'},400);
     return c.json({id:await recordManualContact(runtime.db,p,{teamId,epochId:b.epochId,kind:b.kind as ContactKind,channel:b.channel as 'WHATSAPP'|'EMAIL'|'PHONE'|'IN_PERSON'|'OTHER',occurredAt:b.occurredAt})});
    }
    return c.json({error:'NOT_FOUND'},404);
  }catch(e){const code=e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'REVIEW_REQUIRED';return c.json({error:code},code==='NOT_FOUND'?404:409)}
 });
 app.post('/imports/:mode',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);
  if(!runtime.syntheticOnly)return c.json({error:'NOT_FOUND'},404);
  const mode=c.req.param('mode');if(mode!=='preview'&&mode!=='stage')return c.json({error:'NOT_FOUND'},404);
  if(!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  const raw=await c.req.text();if(raw.length>500_000)return c.json({error:'SNAPSHOT_TOO_LARGE'},400);
  let body:unknown;try{body=JSON.parse(raw)}catch{return c.json({error:'INVALID_REQUEST'},400)}
  if(!body||typeof body!=='object')return c.json({error:'INVALID_REQUEST'},400);
  const input=body as {source?:unknown;snapshot?:unknown;previewToken?:unknown;epochId?:unknown};
  if(input.source!=='FORM1'&&input.source!=='FORM2'||typeof input.epochId!=='string'||!input.snapshot||typeof input.snapshot!=='object')return c.json({error:'INVALID_REQUEST'},400);
  const snapshot=input.snapshot as Snapshot;
  if(!Array.isArray(snapshot.headers)||snapshot.headers.some(x=>typeof x!=='string')||!Array.isArray(snapshot.rows)||snapshot.rows.some(x=>!x||!Array.isArray(x.values)||x.values.some((v:unknown)=>typeof v!=='string')||(x.responseId!==undefined&&typeof x.responseId!=='string')))return c.json({error:'INVALID_REQUEST'},400);
  const config=input.source==='FORM1'?runtime.form1:runtime.form2;
  if(!await permits(runtime.db,p,'registration.write',{seasonId:config.seasonId}))return c.json({error:'NOT_FOUND'},404);
  const active=(await runtime.db.query(stmt("SELECT id FROM authority_epoch WHERE id=? AND season_id=? AND state='ACTIVE' AND authority='LOCAL'",input.epochId,config.seasonId)))[0];if(!active)return c.json({error:'AUTHORITY_REQUIRED'},409);
  // Preview token binds data, actor, epoch and source. No raw values or keys in response.
  const token=await keyedDigest(runtime.keys,'preview',[p.userId,input.epochId,input.source,config.seasonId,snapshot]);
  try{
   if(mode==='preview'){
    const summary=input.source==='FORM1'?await previewForm1(runtime.db,snapshot,runtime.form1,runtime.keys):await previewForm2(runtime.db,snapshot,runtime.form2,runtime.keys);
    return c.json({summary,previewToken:token,syntheticOnly:true});
   }
   if(input.previewToken!==token)return c.json({error:'PREVIEW_REQUIRED'},409);
   if(staging)return c.json({error:'IMPORT_RUNNING'},409);
   staging=true;
   try{
    const summary=input.source==='FORM1'?await stageForm1(runtime.db,snapshot,runtime.form1,runtime.keys,new Date().toISOString(),{userId:p.userId,sessionId:p.sessionId,epochId:input.epochId}):await stageForm2(runtime.db,snapshot,runtime.form2,runtime.keys,new Date().toISOString(),{userId:p.userId,sessionId:p.sessionId,epochId:input.epochId});
    return c.json({summary,syntheticOnly:true});
   }finally{staging=false}
  }catch(e){return c.json({error:e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'IMPORT_REVIEW_REQUIRED'},422)}
 });
 return app;
}
