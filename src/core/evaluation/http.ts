import {registerSkillsAttempt,readSkills} from '../robotics/skills.ts';
import {readReplica} from '../sync/public-replica.ts';
import {exportCsv,exportXlsx} from '../results/exports.ts';
import {stageSyntheticPublication,readPublicResult,readArena} from '../results/publication.ts';
import {stageResults,approveResults,closeResults} from '../results/snapshot.ts';
import {recordConduct,readConduct} from './conduct.ts';
import {receiveAppeal,decideAppeal,stageRoundAnnouncement} from './appeals.ts';import {stageResearchPartial,stageSocialCount} from './phases.ts';
import {Hono} from 'hono';import {getCookie} from 'hono/cookie';import type {AuthOptions} from '../auth/http.ts';import type {Database} from '../db/port.ts';import {readEvaluationCard,writeEvaluationCard,readEvaluationReview,approveEvaluation,returnStaleEvaluation} from './cards.ts';
export interface EvaluationRuntime {db:Database;authority:'LOCAL'|'CLOUD';syntheticOnly:true}
export function evaluationRoutes(options:AuthOptions,runtime:EvaluationRuntime){
 if(!runtime.syntheticOnly)throw Error('EVALUATION_RUNTIME_NOT_ACCEPTED');
 const publicCache=new Map<string,{until:number;body:Promise<string|null>}>();
 const app=new Hono(),cookie=options.secureCookies?'__Host-sncms_session':'sncms_dev_session';
 app.get('/tasks/:taskId',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  try{return c.json({role:'JUDGE',...(await readEvaluationCard(runtime.db,p,c.req.param('taskId'),runtime.authority))})}catch{
   try{return c.json({role:'CHIEF',...(await readEvaluationReview(runtime.db,p,c.req.param('taskId'),runtime.authority))})}catch{return c.json({error:'NOT_FOUND'},404)}}});
 app.post('/tasks/:taskId/:action',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);if(c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);
 if(!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);const raw=await c.req.text();if(raw.length>4000)return c.json({error:'INVALID_REQUEST'},400);
 let b:unknown;try{b=JSON.parse(raw)}catch{return c.json({error:'INVALID_REQUEST'},400)}if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);
 const v=b as Record<string,unknown>,task=c.req.param('taskId'),action=c.req.param('action');
 try{
 if(action==='return-stale'&&Object.keys(v).length===0)return c.json(await returnStaleEvaluation(runtime.db,p,task,runtime.authority),201);
 if(action==='submit'&&Object.keys(v).length===5&&Number.isSafeInteger(v.expectedRevision)&&typeof v.epochId==='string'&&typeof v.ruleVersionId==='string'&&typeof v.commandUuid==='string')return c.json(await writeEvaluationCard(runtime.db,p,task,{expectedRevision:v.expectedRevision as number,epochId:v.epochId,ruleVersionId:v.ruleVersionId,commandUuid:v.commandUuid,value:v.value},runtime.authority));
 if(action==='review'&&Object.keys(v).length<=1&&(v.committeeValue===undefined||typeof v.committeeValue==='string'))return c.json(await readEvaluationReview(runtime.db,p,task,runtime.authority,v.committeeValue as string|undefined));
 if(action==='approve'&&Object.keys(v).length<=3&&typeof v.inputDigest==='string'&&typeof v.reasonCode==='string'&&(v.committeeValue===undefined||typeof v.committeeValue==='string'))return c.json(await approveEvaluation(runtime.db,p,task,{inputDigest:v.inputDigest,reasonCode:v.reasonCode,...(v.committeeValue!==undefined?{committeeValue:v.committeeValue as string}:{})},runtime.authority),201);
 return c.json({error:'INVALID_REQUEST'},400);
 }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'EVALUATION_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.post('/appeals/:action',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);if(c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);
 if(!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);const raw=await c.req.text();if(raw.length>4000)return c.json({error:'INVALID_REQUEST'},400);
 let b:unknown;try{b=JSON.parse(raw)}catch{return c.json({error:'INVALID_REQUEST'},400)}if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);
 const v=b as Record<string,unknown>,action=c.req.param('action'),str=(k:string)=>typeof v[k]==='string'&&String(v[k]).length<=128;
 const shape=(required:string[],optional:string[]=[])=>required.every(str)&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k)&&str(k));
 try{
  if(action==='conduct-read'&&shape(['teamId'],['taskId']))return c.json(await readConduct(runtime.db,p,String(v.teamId),runtime.authority,v.taskId as string|undefined));
  if(action==='conduct-record'&&['teamId','kind','reasonCode','evidenceRef','occurredAt'].every(str)&&Object.keys(v).every(k=>['teamId','kind','reasonCode','evidenceRef','occurredAt','decision','priorEventId','taskId','committeeReviewed'].includes(k)&&(k==='committeeReviewed'?typeof v[k]==='boolean':str(k))))return c.json(await recordConduct(runtime.db,p,String(v.teamId),v as Parameters<typeof recordConduct>[3],runtime.authority),201);
  if(action==='receive'&&shape(['kind','sourceId','teamId','representativeId','reasonCode','evidenceRef'],['taskId'])&&['ROUND_SCORE','RESEARCH_REPORT','RESEARCH_PRESENTATION','SOCIAL_OMISSION'].includes(String(v.kind)))return c.json(await receiveAppeal(runtime.db,p,v as Parameters<typeof receiveAppeal>[2],runtime.authority),201);
  if(action==='decide'&&shape(['appealId','decision','reasonCode','decisionRef'],['correctionRef','taskId'])&&['ACCEPTED','REJECTED'].includes(String(v.decision)))return c.json(await decideAppeal(runtime.db,p,String(v.appealId),v as Parameters<typeof decideAppeal>[3],runtime.authority),201);
  if(action==='announce-round'&&shape(['taskId','attemptId']))return c.json(await stageRoundAnnouncement(runtime.db,p,String(v.taskId),String(v.attemptId),runtime.authority),201);
  if(['announce-research','announce-social'].includes(action)&&['seasonId','categoryId','ruleVersionId','epochId'].every(str)&&Number.isSafeInteger(v.expectedRevision)&&Object.keys(v).length===5){
   const stage=action==='announce-research'?stageResearchPartial:stageSocialCount;
   return c.json(await stage(runtime.db,p,{seasonId:String(v.seasonId),categoryId:String(v.categoryId),ruleVersionId:String(v.ruleVersionId),epochId:String(v.epochId)},v.expectedRevision as number,runtime.authority),201);
  }
  return c.json({error:'INVALID_REQUEST'},400);
 }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'APPEAL_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.post('/results/:action',async c=>{
 const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);
 if(c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
 const raw=await c.req.text();if(raw.length>3000)return c.json({error:'INVALID_REQUEST'},400);let b:unknown;try{b=JSON.parse(raw)}catch{return c.json({error:'INVALID_REQUEST'},400)}if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);
 const v=b as Record<string,unknown>,keys=['seasonId','categoryId','ruleVersionId','epochId'],str=(k:string)=>typeof v[k]==='string'&&String(v[k]).length<=128;
 if(!keys.every(str))return c.json({error:'INVALID_REQUEST'},400);
 const scope={seasonId:String(v.seasonId),categoryId:String(v.categoryId),ruleVersionId:String(v.ruleVersionId),epochId:String(v.epochId)},action=c.req.param('action');
 try{
 if(action==='skills-read'&&Object.keys(v).length===4)return c.json(await readSkills(runtime.db,p,scope,runtime.authority));
 if(action==='skills-register'&&Object.keys(v).length===6&&['teamId','scheduleSlotId'].every(str))return c.json(await registerSkillsAttempt(runtime.db,p,scope,String(v.teamId),String(v.scheduleSlotId),runtime.authority),201);
 if(action==='stage'&&Object.keys(v).length===5&&Number.isSafeInteger(v.expectedRevision))return c.json(await stageResults(runtime.db,p,scope,runtime.authority,v.expectedRevision as number),201);
 if(action==='approve'&&Object.keys(v).length===9&&['snapshotId','digest','privacyRef','reasonCode'].every(str)&&typeof v.privacyReviewed==='boolean')return c.json(await approveResults(runtime.db,p,scope,runtime.authority,{snapshotId:String(v.snapshotId),digest:String(v.digest),privacyReviewed:v.privacyReviewed,privacyRef:String(v.privacyRef),reasonCode:String(v.reasonCode)}),201);
 if(action==='stage-publication'&&Object.keys(v).length===6&&str('approvalId')&&v.syntheticOnly===true){const result=await stageSyntheticPublication(runtime.db,p,scope,runtime.authority,String(v.approvalId),true);publicCache.delete(JSON.stringify([scope.seasonId,scope.categoryId]));return c.json(result,201);}
 if(action==='close'&&Object.keys(v).length===6&&['approvalId','reasonCode'].every(str))return c.json(await closeResults(runtime.db,p,scope,runtime.authority,String(v.approvalId),String(v.reasonCode)),201);
 return c.json({error:'INVALID_REQUEST'},400);
 }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'RESULT_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.get('/public/export/:format/:season/:category',async c=>{
 const format=c.req.param('format'),season=c.req.param('season'),category=c.req.param('category');if(!['csv','xlsx'].includes(format)||!/^[-A-Za-z0-9_]{1,80}$/.test(season)||!/^[-A-Za-z0-9_]{1,80}$/.test(category))return c.json({error:'NOT_FOUND'},404);
 const local=await readPublicResult(runtime.db,season,category),replica=await readReplica(runtime.db,season,category),r=local&&(!replica||local.revision>=replica.revision)?local:replica;if(!r)return c.json({error:'NOT_RELEASED'},404);
 const bytes=await (format==='csv'?exportCsv:exportXlsx)(r as import('../results/exports.ts').ExportRelease,season,category);
 return new Response(bytes as Uint8Array<ArrayBuffer>,{headers:{'Content-Type':format==='csv'?'text/csv; charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':'attachment; filename="sncms-'+season+'-'+category+'-v'+r.revision+'.'+format+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
 });
 app.get('/public/:view/:season/:category',async c=>{
 const season=c.req.param('season'),category=c.req.param('category'),view=c.req.param('view');if(!/^[A-Za-z0-9_-]{1,80}$/.test(season)||!/^[A-Za-z0-9_-]{1,80}$/.test(category)||!['results','arena'].includes(view))return c.json({error:'NOT_FOUND'},404);
 if(view==='arena'){const entry=await readArena(runtime.db,season,category);return entry?c.json(entry):c.json({error:'NOT_RELEASED'},404);}
 // Short process-local cache of allowlisted immutable public text only; no private API response is cached.
 const cacheKey=JSON.stringify([season,category]),now=Date.now();let item=publicCache.get(cacheKey);
 if(!item||item.until<=now){const body=(async()=>{const local=await readPublicResult(runtime.db,season,category),replica=await readReplica(runtime.db,season,category),value=local&&(!replica||local.revision>=replica.revision)?local:replica;return value?JSON.stringify(value):null})();item={until:now+1000,body};if(publicCache.size>=100)publicCache.delete(publicCache.keys().next().value!);publicCache.set(cacheKey,item);}
 try{const value=await item.body;return value?c.body(value,200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}):c.json({error:'NOT_RELEASED'},404);}catch(e){publicCache.delete(cacheKey);throw e;}

 });
 return app;
}
