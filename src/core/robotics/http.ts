import {retryRound} from './draw.ts';
import {transitionRound} from './timing.ts';
import {displayProjection} from './display.ts';
import {Hono} from 'hono';import {getCookie} from 'hono/cookie';
import type {AuthOptions} from '../auth/http.ts';import type {Database} from '../db/port.ts';
import {readOwnCard,writeOwnCard,type CardCommand} from './cards.ts';
import {chiefRoundContext,requestCorrection,approveRound,announceApprovedRound} from './approval.ts';
import {readReconciliation,refreshReconciliation,authorizeReconciliation} from './reconciliation.ts';
export interface RoboticsRuntime{db:Database;authority:'LOCAL'|'CLOUD';syntheticOnly:true;requireReadiness?:boolean}
export function roboticsRoutes(options:AuthOptions,runtime:RoboticsRuntime){
 if(!runtime.syntheticOnly)throw Error('ROBOTICS_RUNTIME_NOT_ACCEPTED');
 const app=new Hono(),cookie=options.secureCookies?'__Host-sncms_session':'sncms_dev_session';
 app.get('/public/displays',async c=>{try{return c.json(await displayProjection(runtime.db))}catch{return c.json({error:'DISPLAY_UNAVAILABLE'},503)}});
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
 app.get('/tasks/:taskId/chief',async c=>{
   const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);
   try{return c.json(await chiefRoundContext(runtime.db,p,c.req.param('taskId'),runtime.authority))}catch{return c.json({error:'NOT_FOUND'},404)}
 });
 app.post('/tasks/:taskId/attempts/:attemptId/:action',async c=>{
   const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);
   if(c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);
   if(!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
   const raw=await c.req.text();if(raw.length>2048)return c.json({error:'INVALID_REQUEST'},400);
   let b:unknown;try{b=JSON.parse(raw)}catch{return c.json({error:'INVALID_REQUEST'},400)}
   if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);
   const v=b as Record<string,unknown>,task=c.req.param('taskId'),attempt=c.req.param('attemptId');
   if(['start','end'].includes(c.req.param('action'))&&Object.keys(v).length===0){try{return c.json(await transitionRound(runtime.db,p,task,attempt,c.req.param('action')==='start'?'START':'END',runtime.authority,new Date(),runtime.requireReadiness===true))}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':e instanceof Error&&e.message==='ROUND_PREREQUISITES'?'ROUND_PREREQUISITES':'ROUND_NOT_READY'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}}
   if(c.req.param('action')==='retry'&&Object.keys(v).length===1&&['ARENA_INTERRUPTION','STAFF_ERROR','SAFETY_STOP','COMMITTEE_REPLAY'].includes(String(v.reasonCode))){try{const {a}=await authorizeReconciliation(runtime.db,p,task,attempt,runtime.authority,true);return c.json(await retryRound(runtime.db,p,{roundId:a.round_id,taskId:task,epochId:a.epoch_id,expectedAttemptId:attempt,reasonCode:String(v.reasonCode)},runtime.authority),201)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}}
   if(c.req.param('action')==='announce'&&Object.keys(v).length===1&&Number.isSafeInteger(v.revision)){try{return c.json(await announceApprovedRound(runtime.db,p,task,attempt,Number(v.revision),runtime.authority))}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}}
   if(c.req.param('action')==='refresh'&&Object.keys(v).length===0){try{return c.json(await refreshReconciliation(runtime.db,p,task,attempt,runtime.authority))}catch{return c.json({error:'REVIEW_REQUIRED'},409)}}
   if(!Number.isSafeInteger(v.expectedApprovalRevision)||typeof v.reasonCode!=='string')return c.json({error:'INVALID_REQUEST'},400);
   try{
    if(['approve','approve-and-announce'].includes(c.req.param('action'))&&Object.keys(v).length===5&&typeof v.matchId==='string'&&typeof v.inputDigest==='string'&&Number.isSafeInteger(v.matchRevision))return c.json(await approveRound(runtime.db,p,task,attempt,{matchId:v.matchId,matchRevision:v.matchRevision as number,inputDigest:v.inputDigest,expectedApprovalRevision:v.expectedApprovalRevision as number,reasonCode:v.reasonCode,announce:c.req.param('action')==='approve-and-announce'},runtime.authority),201);
    if(c.req.param('action')==='correction'&&Object.keys(v).length===4&&typeof v.decisionRef==='string'&&v.reviewedOutsideSystem===true)return c.json(await requestCorrection(runtime.db,p,task,attempt,{decisionRef:v.decisionRef,reviewedOutsideSystem:true,expectedApprovalRevision:v.expectedApprovalRevision as number,reasonCode:v.reasonCode},runtime.authority),201);
    return c.json({error:'INVALID_REQUEST'},400);
   }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });
 return app;
}
