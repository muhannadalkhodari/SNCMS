import {Hono} from 'hono';import {getCookie} from 'hono/cookie';
import type {AuthOptions} from '../auth/http.ts';import type {Database} from '../db/port.ts';
import {readOwnCard,writeOwnCard,type CardCommand} from './cards.ts';
import {readReconciliation,refreshReconciliation} from './reconciliation.ts';
export interface RoboticsRuntime{db:Database;authority:'LOCAL'|'CLOUD';syntheticOnly:true}
export function roboticsRoutes(options:AuthOptions,runtime:RoboticsRuntime){
 if(!runtime.syntheticOnly)throw Error('ROBOTICS_RUNTIME_NOT_ACCEPTED');
 const app=new Hono(),cookie=options.secureCookies?'__Host-sncms_session':'sncms_dev_session';
 app.get('/tasks/:taskId/card',async c=>{
  const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  try{return c.json(await readOwnCard(runtime.db,p,c.req.param('taskId')))}catch{return c.json({error:'NOT_FOUND'},404)}
 });
 app.post('/tasks/:taskId/card/revisions',async c=>{
  const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  if(c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);
  if(!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  const raw=await c.req.text();if(raw.length>200_000)return c.json({error:'INVALID_REQUEST'},400);
  let b:unknown;try{b=JSON.parse(raw)}catch{return c.json({error:'INVALID_REQUEST'},400)}
  if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);
  const v=b as CardCommand;
  if(Object.keys(v).length!==9||v.taskId!==c.req.param('taskId')||![v.taskId,v.attemptId,v.drawId,v.ruleVersionId,v.epochId,v.commandUuid].every(x=>typeof x==='string'&&x.length<=128))return c.json({error:'INVALID_REQUEST'},400);
  try{const result=await writeOwnCard(runtime.db,p,v,runtime.authority);let reconciliation=null;if(v.state==='SUBMITTED'){try{reconciliation=await refreshReconciliation(runtime.db,p,v.taskId,v.attemptId,runtime.authority)}catch{/* ACK remains durable; reload current reconciliation. */}}return c.json({...result,reconciliation},result.replayed?200:201)}catch(e){
   const code=e instanceof Error?e.message:'INVALID_CARD';
   return c.json({error:code==='NOT_FOUND'?'NOT_FOUND':/^(STALE|ATTEMPT_STATE|CARD_.*CONFLICT)/.test(code)?'REVISION_CONFLICT':'CARD_REVIEW_REQUIRED'},code==='NOT_FOUND'?404:/^(STALE|ATTEMPT_STATE|CARD_.*CONFLICT)/.test(code)?409:422)
  }
 });
 app.get('/tasks/:taskId/attempts/:attemptId/reconciliation',async c=>{
   const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);
   try{return c.json(await readReconciliation(runtime.db,p,c.req.param('taskId'),c.req.param('attemptId'),runtime.authority))}catch{return c.json({error:'NOT_FOUND'},404)}
 });
 return app;
}
