import {Hono} from 'hono';import {getCookie} from 'hono/cookie';import type {AuthOptions} from '../auth/http.ts';import type {Database} from '../db/port.ts';import {readEvaluationCard,writeEvaluationCard,readEvaluationReview,approveEvaluation} from './cards.ts';
export interface EvaluationRuntime {db:Database;authority:'LOCAL'|'CLOUD';syntheticOnly:true}
export function evaluationRoutes(options:AuthOptions,runtime:EvaluationRuntime){
 if(!runtime.syntheticOnly)throw Error('EVALUATION_RUNTIME_NOT_ACCEPTED');
 const app=new Hono(),cookie=options.secureCookies?'__Host-sncms_session':'sncms_dev_session';
 app.get('/tasks/:taskId',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  try{return c.json({role:'JUDGE',...(await readEvaluationCard(runtime.db,p,c.req.param('taskId'),runtime.authority))})}catch{
   try{return c.json({role:'CHIEF',...(await readEvaluationReview(runtime.db,p,c.req.param('taskId'),runtime.authority))})}catch{return c.json({error:'NOT_FOUND'},404)}}});
 app.post('/tasks/:taskId/:action',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);if(c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);
 if(!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);const raw=await c.req.text();if(raw.length>4000)return c.json({error:'INVALID_REQUEST'},400);
 let b:unknown;try{b=JSON.parse(raw)}catch{return c.json({error:'INVALID_REQUEST'},400)}if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);
 const v=b as Record<string,unknown>,task=c.req.param('taskId'),action=c.req.param('action');
 try{
 if(action==='submit'&&Object.keys(v).length===5&&Number.isSafeInteger(v.expectedRevision)&&typeof v.epochId==='string'&&typeof v.ruleVersionId==='string'&&typeof v.commandUuid==='string')return c.json(await writeEvaluationCard(runtime.db,p,task,{expectedRevision:v.expectedRevision as number,epochId:v.epochId,ruleVersionId:v.ruleVersionId,commandUuid:v.commandUuid,value:v.value},runtime.authority));
 if(action==='review'&&Object.keys(v).length<=1&&(v.committeeValue===undefined||typeof v.committeeValue==='string'))return c.json(await readEvaluationReview(runtime.db,p,task,runtime.authority,v.committeeValue as string|undefined));
 if(action==='approve'&&Object.keys(v).length<=3&&typeof v.inputDigest==='string'&&typeof v.reasonCode==='string'&&(v.committeeValue===undefined||typeof v.committeeValue==='string'))return c.json(await approveEvaluation(runtime.db,p,task,{inputDigest:v.inputDigest,reasonCode:v.reasonCode,...(v.committeeValue!==undefined?{committeeValue:v.committeeValue as string}:{})},runtime.authority),201);
 return c.json({error:'INVALID_REQUEST'},400);
 }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'EVALUATION_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 return app;
}
