import {boundMaterial,componentKind,type Component} from './material.ts';
import {stmt,type Database,type Statement} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {sha256} from '../auth/crypto.ts';
import {auditInsert} from '../access/audit.ts';
import {researchScore,aggregateExact,RESEARCH_MAX,type ResearchComponent,type AggregationPolicy} from './research.ts';
import {socialRubric,criterionQuantumValid} from './social.ts';
import type {Exact} from './exact.ts';
type Scope={task_id:string;season_id:string;category_id:string;team_id:string;department:'RESEARCH'|'SOCIAL';component:string;rule_version_id:string;config_json:string;submission_rev_id:string|null;authority:'LOCAL'|'CLOUD';epoch_id:string};
type Card={id:string;task_id:string;rev:number;author_id:string;payload_json:string;score_n:string;score_d:string;digest:string};
async function scope(db:Database,p:Principal,taskId:string,authority:'LOCAL'|'CLOUD',chief=false){
 const table=chief?'evaluation_chief_scope':'evaluation_assignment';
 const row=(await db.query<Scope>(stmt(`SELECT a.*,rv.config_json,e.authority,e.id epoch_id FROM ${table} a
 JOIN scoped_task t ON t.id=a.task_id AND t.season_id=a.season_id AND t.category_id=a.category_id
 JOIN team team ON team.id=a.team_id AND team.season_id=a.season_id AND team.category_id=a.category_id
 JOIN season_current_rule cr ON cr.season_id=a.season_id AND cr.rule_version_id=a.rule_version_id JOIN rule_version rv ON rv.id=a.rule_version_id AND rv.approval_status='APPROVED'
 JOIN authority_epoch e ON e.season_id=a.season_id AND e.state='ACTIVE' WHERE a.task_id=? AND t.state='ACTIVE' AND t.assigned_user_id=?`,taskId,p.userId)))[0];
 const expected=row?.department==='RESEARCH'?(chief?'research.approve':'research.submit'):(chief?'social.approve':'social.submit');
 if(!row||row.authority!==authority||!await permits(db,p,expected,{seasonId:row.season_id,categoryId:row.category_id,taskId}))throw Error('NOT_FOUND');
 return row;
}
const scopeArgs=(s:Scope)=>[s.team_id,s.department,s.component,s.rule_version_id] as const;
function max(s:Scope){if(s.department==='SOCIAL'&&['C1','C2','C3','C4'].includes(s.component))return 25;if(s.department!=='RESEARCH'||!Object.hasOwn(RESEARCH_MAX,s.component))throw Error('COMPONENT_NOT_SUPPORTED');return RESEARCH_MAX[s.component as ResearchComponent]}
function parseValue(s:Scope,value:unknown){if(s.department==='SOCIAL'){const {criteria,score}=socialRubric(value);return {payload:JSON.stringify({criteria}),score}}if(typeof value!=='string')throw Error('CARD_VALUE_INVALID');return {payload:JSON.stringify({score:value}),score:researchScore(s.component as ResearchComponent,value)}}
async function approval(db:Database,s:Scope){return (await db.query<{id:string;revision:number;input_digest:string;score_n:string;score_d:string}>(stmt('SELECT id,revision,input_digest,score_n,score_d FROM evaluation_approval WHERE team_id=? AND department=? AND component=? AND rule_version_id=? ORDER BY revision DESC LIMIT 1',...scopeArgs(s))))[0]??null}
async function openCorrection(db:Database,s:Scope){return (await db.query<{id:string;prior_approval_id:string}>(stmt(`SELECT c.id,c.prior_approval_id FROM evaluation_correction_request c JOIN evaluation_approval e ON e.id=c.prior_approval_id WHERE e.team_id=? AND e.department=? AND e.component=? AND e.rule_version_id=? AND c.closed_at IS NULL AND e.revision=(SELECT MAX(x.revision) FROM evaluation_approval x WHERE x.team_id=e.team_id AND x.department=e.department AND x.component=e.component AND x.rule_version_id=e.rule_version_id)`,...scopeArgs(s))))[0]??null}
const writableApproval=`(NOT EXISTS(SELECT 1 FROM evaluation_approval WHERE team_id=? AND department=? AND component=? AND rule_version_id=?) OR EXISTS(SELECT 1 FROM evaluation_correction_request c JOIN evaluation_approval e ON e.id=c.prior_approval_id WHERE e.team_id=? AND e.department=? AND e.component=? AND e.rule_version_id=? AND c.closed_at IS NULL AND e.revision=(SELECT MAX(x.revision) FROM evaluation_approval x WHERE x.team_id=e.team_id AND x.department=e.department AND x.component=e.component AND x.rule_version_id=e.rule_version_id)))`;
function guard(s:Scope,p:Principal,chief:boolean,authority:string,at:string){
 const id=crypto.randomUUID(),role=chief?'COMPETITION_CHIEF':s.department==='RESEARCH'?'RESEARCH_JUDGE':'SOCIAL_JUDGE';
 return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM scoped_task t JOIN role_assignment r ON r.task_id=t.id AND r.season_id=t.season_id AND r.category_id=t.category_id AND r.user_id=?
 JOIN session ss ON ss.id=? AND ss.user_id=r.user_id JOIN user_account u ON u.id=r.user_id JOIN authority_epoch e ON e.season_id=t.season_id JOIN season_current_rule cr ON cr.season_id=t.season_id
 WHERE t.id=? AND t.season_id=? AND t.category_id=? AND t.state='ACTIVE' AND r.role_code=? AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?)
 AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE' AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND cr.rule_version_id=? AND (?=1 OR t.assigned_user_id=r.user_id)) THEN 1 ELSE 0 END`,id,p.userId,p.sessionId,s.task_id,s.season_id,s.category_id,role,at,at,s.epoch_id,authority,s.rule_version_id,chief?1:0),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
async function materialContext(db:Database,s:Scope){
 const kind=componentKind(s.component as Component),args=[s.team_id,s.season_id,kind,s.rule_version_id] as const;
 const from=" FROM submission sub JOIN submission_rev r ON r.submission_id=sub.id AND r.season_id=sub.season_id WHERE sub.team_id=? AND sub.season_id=? AND sub.kind=? AND r.rule_version_id=?";
 const revisionCount="(SELECT COUNT(*)"+from+")",verificationCount="(SELECT COALESCE(SUM((SELECT COUNT(*) FROM submission_verification v WHERE v.submission_rev_id=r.id)),0)"+from+")";
 const snapshot=s.submission_rev_id?(await db.query<{r:number;v:number}>(stmt("SELECT "+revisionCount+" r,"+verificationCount+" v",...args,...args)))[0]:null;
 const material=await boundMaterial(db,s);
 const guardId=crypto.randomUUID(),begin=snapshot?stmt("INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN "+revisionCount+"=? AND "+verificationCount+"=? THEN 1 ELSE 0 END",guardId,...args,snapshot.r,...args,snapshot.v):null;
 return {material,begin:begin?[begin]:[],end:begin?[stmt('DELETE FROM write_guard WHERE id=?',guardId)]:[]};
}
function materialView(m:Awaited<ReturnType<typeof boundMaterial>>){const {fileId,...view}=m;return view}
export async function evaluationFileScope(db:Database,p:Principal,taskId:string,authority:'LOCAL'|'CLOUD'){
 let s:Scope;try{s=await scope(db,p,taskId,authority)}catch{s=await scope(db,p,taskId,authority,true)}
 const m=await boundMaterial(db,s);if(m.state!=='AVAILABLE'||!m.fileId)throw Error('NOT_FOUND');
 return {seasonId:s.season_id,teamId:s.team_id,fileId:m.fileId};
}
export async function readEvaluationCard(db:Database,p:Principal,taskId:string,authority:'LOCAL'|'CLOUD'){
 const s=await scope(db,p,taskId,authority),head=(await db.query<Card>(stmt('SELECT * FROM evaluation_card_rev WHERE task_id=? ORDER BY rev DESC LIMIT 1',taskId)))[0];
 const team=(await db.query<{name:string;code:string}>(stmt('SELECT coalesce(final_name,initial_name) name,team_code code FROM team WHERE id=? AND season_id=?',s.team_id,s.season_id)))[0];
 return {team,material:materialView(await boundMaterial(db,s)),taskId,department:s.department,component:s.component,teamId:s.team_id,ruleVersionId:s.rule_version_id,epochId:s.epoch_id,max:max(s),revision:head?.rev??0,payload:head?JSON.parse(head.payload_json):null,approved:!!await approval(db,s)&&!await openCorrection(db,s)};
}
export async function writeEvaluationCard(db:Database,p:Principal,taskId:string,input:{expectedRevision:number;epochId:string;ruleVersionId:string;commandUuid:string;value:unknown},authority:'LOCAL'|'CLOUD',now=new Date()){
 const s=await scope(db,p,taskId,authority);if(s.rule_version_id!==input.ruleVersionId||s.epoch_id!==input.epochId||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||!/^[a-f0-9-]{36}$/i.test(input.commandUuid))throw Error('EVALUATION_CONTEXT');
 const {payload,score}=parseValue(s,input.value),digest=await sha256(JSON.stringify([taskId,input.expectedRevision,s.epoch_id,s.rule_version_id,payload]));
 const receipt=async()=>{const r=(await db.query<Card>(stmt('SELECT * FROM evaluation_card_rev WHERE author_id=? AND epoch_id=? AND command_uuid=?',p.userId,s.epoch_id,input.commandUuid)))[0];if(!r)return null;if(r.digest!==digest)throw Error('COMMAND_CONFLICT');return {revision:r.rev,id:r.id,score,replayed:true}};
 const old=await receipt();if(old)return old;
 const mc=await materialContext(db,s);if(mc.material.state==='REVIEW_REQUIRED')throw Error('SUBMISSION_REVIEW_REQUIRED');
 if(await approval(db,s)&&!await openCorrection(db,s))throw Error('EVALUATION_CORRECTION_REQUIRED');
 const prev=(await db.query<{n:number}>(stmt('SELECT COALESCE(MAX(rev),0) n FROM evaluation_card_rev WHERE task_id=?',taskId)))[0]?.n??0;if(prev!==input.expectedRevision)throw Error('STALE_EVALUATION');
 const id=crypto.randomUUID(),at=now.toISOString(),g=guard(s,p,false,authority,at),h=crypto.randomUUID(),rev=prev+1;
 try{await db.batch([g.begin,...mc.begin,stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN COALESCE((SELECT MAX(rev) FROM evaluation_card_rev WHERE task_id=?),0)=? AND ${writableApproval} THEN 1 ELSE 0 END`,h,taskId,prev,...scopeArgs(s),...scopeArgs(s)),
 stmt('INSERT INTO evaluation_card_rev(id,task_id,rev,author_id,epoch_id,command_uuid,payload_json,score_n,score_d,digest,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,taskId,rev,p.userId,s.epoch_id,input.commandUuid,payload,score.numerator,score.denominator,digest,at),await auditInsert({seasonId:s.season_id,epochId:s.epoch_id,actorId:p.userId,action:'EVALUATION_CARD',targetKind:'TEAM',targetId:s.team_id,priorRevision:prev,newRevision:rev,reasonCode:'CARD_SUBMITTED',at}),stmt('DELETE FROM write_guard WHERE id=?',h),...mc.end,g.end])}
 catch{const retry=await receipt();if(retry)return retry;throw Error('EVALUATION_CONFLICT')}
 return {revision:rev,id,score,replayed:false};
}
async function heads(db:Database,s:Scope){
 return db.query<{task_id:string;judge_name:string;id:string|null;author_id:string|null;score_n:string|null;score_d:string|null;payload_json:string|null;digest:string|null;submission_rev_id:string|null}>(stmt(`SELECT a.task_id,coalesce(sp.display_name,u.login) judge_name,a.submission_rev_id,v.id,v.author_id,v.score_n,v.score_d,v.payload_json,v.digest FROM evaluation_assignment a JOIN scoped_task t ON t.id=a.task_id AND t.state='ACTIVE' JOIN user_account u ON u.id=t.assigned_user_id LEFT JOIN staff_profile sp ON sp.user_id=u.id AND sp.season_id=a.season_id
 LEFT JOIN evaluation_card_rev v ON v.task_id=a.task_id AND v.rev=(SELECT MAX(x.rev) FROM evaluation_card_rev x WHERE x.task_id=a.task_id)
 WHERE a.team_id=? AND a.department=? AND a.component=? AND a.rule_version_id=? ORDER BY a.task_id`,...scopeArgs(s)));
}
function policy(s:Scope):AggregationPolicy|null{const config=JSON.parse(s.config_json) as {researchAggregation?:AggregationPolicy;socialAggregation?:AggregationPolicy};return (s.department==='RESEARCH'?config.researchAggregation:config.socialAggregation)??null}
async function derive(db:Database,s:Scope,committeeValue?:string){
 const material=await boundMaterial(db,s),cards=await heads(db,s),missing=cards.filter(c=>c.id===null).length;const aggregation=policy(s);
 let result=missing||!cards.length?{status:'PENDING' as const,value:null,display:null,reason:'MISSING_CARD'}:aggregateExact(cards.map(c=>({numerator:c.score_n!,denominator:c.score_d!})),max(s),aggregation,committeeValue);
 if(cards.some(c=>c.submission_rev_id!==s.submission_rev_id))result={status:'REVIEW_REQUIRED',value:null,display:null,reason:'SUBMISSION_REVISION_CONFLICT'};
 if(s.department==='SOCIAL'&&result.status==='READY'&&cards.some(c=>c.payload_json!==null&&!criterionQuantumValid(socialRubric(JSON.parse(c.payload_json).criteria).criteria,aggregation?.quantum)))result={status:'REVIEW_REQUIRED',value:null,display:null,reason:'CRITERION_QUANTUM_REQUIRED'};
 if(material.state==='REVIEW_REQUIRED')result={status:'REVIEW_REQUIRED',value:null,display:null,reason:'SUBMISSION_REVIEW_REQUIRED'};
 const digest=await sha256(JSON.stringify([s.team_id,s.department,s.component,s.rule_version_id,cards.map(c=>[c.task_id,c.id,c.digest]),aggregation,committeeValue??null]));
 return {cards,result,digest,aggregation,material};
}
export async function readEvaluationReview(db:Database,p:Principal,taskId:string,authority:'LOCAL'|'CLOUD',committeeValue?:string){
 const s=await scope(db,p,taskId,authority,true),d=await derive(db,s,committeeValue),old=await approval(db,s),correction=await openCorrection(db,s);
 const team=(await db.query<{name:string;code:string}>(stmt('SELECT coalesce(final_name,initial_name) name,team_code code FROM team WHERE id=? AND season_id=?',s.team_id,s.season_id)))[0];
 return {team,material:materialView(d.material),taskId,teamId:s.team_id,department:s.department,component:s.component,max:max(s),epochId:s.epoch_id,ruleVersionId:s.rule_version_id,cards:d.cards.map(c=>({taskId:c.task_id,judgeName:c.judge_name,revisionId:c.id,score:c.score_n===null?null:{numerator:c.score_n,denominator:c.score_d},payload:c.payload_json?JSON.parse(c.payload_json):null})),candidate:d.result,inputDigest:d.digest,policy:d.aggregation,approval:old,correctionOpen:!!correction,canApprove:d.result.status==='READY'&&(!old||!!correction&&old.input_digest!==d.digest)};
}
export async function approveEvaluation(db:Database,p:Principal,taskId:string,input:{inputDigest:string;reasonCode:string;committeeValue?:string},authority:'LOCAL'|'CLOUD',now=new Date()){
 const s=await scope(db,p,taskId,authority,true);if(!/^[A-Z0-9_]{3,64}$/.test(input.reasonCode))throw Error('REASON_REQUIRED');
 const mc=await materialContext(db,s);if(mc.material.state==='REVIEW_REQUIRED')throw Error('SUBMISSION_REVIEW_REQUIRED');
 const d=await derive(db,s,input.committeeValue),prior=await approval(db,s),correction=await openCorrection(db,s),revision=(prior?.revision??0)+1;
 if(d.result.status!=='READY'||!d.result.value||d.digest!==input.inputDigest||d.cards.some(c=>c.author_id===p.userId)||(prior&&(!correction||prior.input_digest===d.digest)))throw Error('EVALUATION_REVIEW_REQUIRED');
 const at=now.toISOString(),id=crypto.randomUUID(),g=guard(s,p,true,authority,at),h=crypto.randomUUID(),commands:Statement[]=[g.begin,...mc.begin,stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN ${writableApproval} AND COALESCE((SELECT MAX(revision) FROM evaluation_approval WHERE team_id=? AND department=? AND component=? AND rule_version_id=?),0)=? AND (SELECT COUNT(*) FROM evaluation_assignment a JOIN scoped_task t ON t.id=a.task_id AND t.state='ACTIVE' WHERE a.team_id=? AND a.department=? AND a.component=? AND a.rule_version_id=?)=? THEN 1 ELSE 0 END`,h,...scopeArgs(s),...scopeArgs(s),...scopeArgs(s),revision-1,...scopeArgs(s),d.cards.length)];
 for(const c of d.cards){const check=crypto.randomUUID();commands.push(stmt("INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM scoped_task WHERE id=? AND state='ACTIVE') AND COALESCE((SELECT id FROM evaluation_card_rev WHERE task_id=? ORDER BY rev DESC LIMIT 1),'')=? THEN 1 ELSE 0 END",check,c.task_id,c.task_id,c.id!),stmt('DELETE FROM write_guard WHERE id=?',check))}
 commands.push(stmt('INSERT INTO evaluation_approval(id,season_id,category_id,team_id,department,component,rule_version_id,revision,input_digest,score_n,score_d,approver_id,reason_code,decision_ref,created_at,submission_rev_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,s.season_id,s.category_id,s.team_id,s.department,s.component,s.rule_version_id,revision,d.digest,d.result.value.numerator,d.result.value.denominator,p.userId,input.reasonCode,d.aggregation?.decisionRef??null,at,s.submission_rev_id),...d.cards.map(c=>stmt('INSERT INTO evaluation_approval_ref(approval_id,card_rev_id) VALUES(?,?)',id,c.id!)),await auditInsert({seasonId:s.season_id,epochId:s.epoch_id,actorId:p.userId,action:'EVALUATION_APPROVED',targetKind:'TEAM',targetId:s.team_id,priorRevision:revision-1,newRevision:revision,reasonCode:input.reasonCode,at}),stmt('DELETE FROM write_guard WHERE id=?',h),g.end);
 if(correction)commands.splice(commands.length-2,0,stmt('UPDATE evaluation_correction_request SET closed_at=? WHERE id=? AND closed_at IS NULL',at,correction.id));
 commands.push(...mc.end);await db.batch(commands);return {id,score:d.result.value,status:'APPROVED'};
}

/** An unapproved stale material cannot be rebound silently. The assigned chief explicitly returns the prior cards; history is retained. */
export async function returnStaleEvaluation(db:Database,p:Principal,taskId:string,authority:'LOCAL'|'CLOUD',now=new Date()){
 const s=await scope(db,p,taskId,authority,true),mc=await materialContext(db,s);
 if(mc.material.state!=='REVIEW_REQUIRED'||await approval(db,s))throw Error('CORRECTION_REQUIRED');
 const cards=await heads(db,s);if(!cards.some(c=>c.id))throw Error('NO_SUBMITTED_CARD');
 const g=guard(s,p,true,authority,now.toISOString()),h=crypto.randomUUID(),ids=[...cards.map(c=>c.task_id),taskId];
 const args=scopeArgs(s),at=now.toISOString();
 await db.batch([g.begin,...mc.begin,stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN NOT EXISTS(SELECT 1 FROM evaluation_approval WHERE team_id=? AND department=? AND component=? AND rule_version_id=?) AND (SELECT COUNT(*) FROM evaluation_assignment a JOIN scoped_task t ON t.id=a.task_id AND t.state='ACTIVE' WHERE a.team_id=? AND a.department=? AND a.component=? AND a.rule_version_id=?)=? THEN 1 ELSE 0 END`,h,...args,...args,cards.length),
 ...ids.flatMap(id=>[stmt("UPDATE role_assignment SET state='REVOKED' WHERE task_id=? AND state='ACTIVE'",id),stmt("UPDATE scoped_task SET state='REVOKED',revision=revision+1 WHERE id=? AND state='ACTIVE'",id)]),
 await auditInsert({seasonId:s.season_id,epochId:s.epoch_id,actorId:p.userId,action:'EVALUATION_RETURNED',targetKind:'TEAM',targetId:s.team_id,priorRevision:null,newRevision:null,reasonCode:'MATERIAL_REVISION_CHANGED',at}),stmt('DELETE FROM write_guard WHERE id=?',h),...mc.end,g.end]);
 return {state:'RETURNED'};
}
