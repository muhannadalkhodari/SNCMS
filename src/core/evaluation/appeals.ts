import {stmt,type Database,type Statement} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {authorizeReconciliation,deriveMatch} from '../robotics/reconciliation.ts';
import {phaseAppealOpen} from './phases.ts';
type Authority='LOCAL'|'CLOUD';
type Kind='ROUND_SCORE'|'RESEARCH_REPORT'|'RESEARCH_PRESENTATION'|'SOCIAL_OMISSION';
const code=(s:string)=>{if(!/^[A-Z0-9_]{3,64}$/.test(s))throw Error('REASON_REQUIRED');return s};
const ref=(s:string)=>{if(!/^[a-zA-Z0-9_-]{3,100}$/.test(s))throw Error('OPAQUE_REFERENCE_REQUIRED');return s};
export function roundAppealWindow(announcedAt:string){if(!Number.isFinite(Date.parse(announcedAt)))throw Error('TIME_REQUIRED');return {announcedAt,appealUntil:new Date(Date.parse(announcedAt)+600_000).toISOString()}}
export async function stageRoundAnnouncement(db:Database,p:Principal,taskId:string,attemptId:string,authority:Authority,now=new Date(),expectedRevision?:number){
 const {a}=await authorizeReconciliation(db,p,taskId,attemptId,authority,true);
 const approval=(await db.query<{id:string;revision:number;input_digest:string}>(stmt("SELECT id,revision,input_digest FROM round_approval WHERE attempt_id=? AND NOT EXISTS(SELECT 1 FROM round_correction_request WHERE attempt_id=? AND state='OPEN') ORDER BY revision DESC LIMIT 1",attemptId,attemptId)))[0];if(!approval||a.state!=='ENDED'||expectedRevision!==undefined&&approval.revision!==expectedRevision)throw Error('ROUND_NOT_APPROVED');
 const existing=(await db.query<{id:string;projection_json:string;announced_at:string;appeal_until:string}>(stmt('SELECT id,projection_json,announced_at,appeal_until FROM round_announcement WHERE approval_id=?',approval.id)))[0];if(existing)return {id:existing.id,projection:JSON.parse(existing.projection_json) as {team_code:string;score:number}[],announcedAt:existing.announced_at,appealUntil:existing.appeal_until,replayed:true};
 const {result}=await deriveMatch(db,a);if(result.status!=='MATCHED'||result.inputDigest!==approval.input_digest)throw Error('ANNOUNCEMENT_STALE');
 const projection=await db.query<{team_code:string;score:number}>(stmt('SELECT t.team_code,r.score FROM round_score_rev r JOIN round_slot s ON s.id=r.round_slot_id JOIN team t ON t.id=s.team_id WHERE r.approval_id=? ORDER BY t.team_code',approval.id));
 const first=(await db.query<{appeal_until:string}>(stmt('SELECT appeal_until FROM round_announcement WHERE attempt_id=? ORDER BY revision LIMIT 1',attemptId)))[0];
 const at=now.toISOString(),window=roundAppealWindow(at),id=crypto.randomUUID(),g=crypto.randomUUID();if(!projection.length)throw Error('ROUND_NOT_APPROVED');
 await db.batch([stmt("INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM round_approval WHERE id=? AND revision=(SELECT MAX(revision) FROM round_approval WHERE attempt_id=?)) AND EXISTS(SELECT 1 FROM round_attempt WHERE id=? AND state='ENDED') AND NOT EXISTS(SELECT 1 FROM round_announcement WHERE approval_id=?) AND NOT EXISTS(SELECT 1 FROM round_correction_request WHERE attempt_id=? AND state='OPEN') AND EXISTS(SELECT 1 FROM authority_epoch e JOIN season_current_rule cr ON cr.season_id=e.season_id JOIN role_assignment r ON r.season_id=e.season_id JOIN session ss ON ss.user_id=r.user_id AND ss.id=? JOIN user_account u ON u.id=r.user_id JOIN scoped_task t ON t.id=r.task_id AND t.state='ACTIVE' JOIN round_task_link l ON l.task_id=t.id AND l.round_id=? WHERE e.id=? AND e.authority=? AND e.state='ACTIVE' AND cr.rule_version_id=? AND r.user_id=? AND r.task_id=? AND r.category_id=? AND r.role_code='COMPETITION_CHIEF' AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE') THEN 1 ELSE 0 END",g,approval.id,attemptId,attemptId,approval.id,attemptId,p.sessionId,a.round_id,a.epoch_id,authority,a.rule_version_id,p.userId,taskId,a.category_id,at,at),
 stmt('INSERT INTO round_announcement VALUES(?,?,?,?,?,?,?,?)',id,attemptId,approval.id,approval.revision,JSON.stringify(projection),at,first?.appeal_until??window.appealUntil,p.userId),await auditInsert({seasonId:a.season_id,epochId:a.epoch_id,actorId:p.userId,action:'ROUND_ANNOUNCED',targetKind:'ROUND',targetId:a.round_id,priorRevision:approval.revision-1,newRevision:approval.revision,reasonCode:'INTERNAL_ANNOUNCEMENT',at}),stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,projection,announcedAt:at,appealUntil:first?.appeal_until??window.appealUntil};
}
type Context={season_id:string;category_id:string;rule_version_id:string;epoch_id:string;announced_at:string;appeal_until:string;phase?:string;attempt_id?:string;projection_json:string};
async function context(db:Database,kind:Kind,sourceId:string){
 if(kind==='ROUND_SCORE')return (await db.query<Context>(stmt('SELECT a.season_id,a.category_id,a.rule_version_id,a.epoch_id,n.announced_at,n.appeal_until,n.projection_json,a.id attempt_id FROM round_announcement n JOIN round_attempt a ON a.id=n.attempt_id WHERE n.id=?',sourceId)))[0];
 if(!['RESEARCH_REPORT','RESEARCH_PRESENTATION','SOCIAL_OMISSION'].includes(kind))throw Error('APPEAL_KIND');
 const r=(await db.query<Context>(stmt('SELECT * FROM phase_announcement WHERE id=?',sourceId)))[0];return r?.phase===(kind==='SOCIAL_OMISSION'?'SOCIAL_COUNT':'RESEARCH_PARTIAL')?r:undefined;
}
async function activeGuard(db:Database,p:Principal,s:Context,authority:Authority,cap:'appeal.write'|'appeal.review',taskId:string|null,now:Date){
 if(!await permits(db,p,cap,{seasonId:s.season_id,categoryId:s.category_id,...(taskId?{taskId}:{})},now))throw Error('NOT_FOUND');
 const id=crypto.randomUUID(),at=now.toISOString();
 return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM authority_epoch e JOIN season_current_rule cr ON cr.season_id=e.season_id JOIN role_assignment r ON r.season_id=e.season_id JOIN session ss ON ss.user_id=r.user_id AND ss.id=? JOIN user_account u ON u.id=r.user_id WHERE e.id=? AND e.authority=? AND e.state='ACTIVE' AND cr.rule_version_id=? AND r.user_id=? AND r.state='ACTIVE' AND (r.category_id IS NULL OR r.category_id=?) AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE' AND ((r.task_id IS NULL AND r.role_code=?) OR (r.task_id=? AND r.role_code=? AND EXISTS(SELECT 1 FROM scoped_task t WHERE t.id=r.task_id AND t.kind='APPEAL' AND t.state='ACTIVE')))) THEN 1 ELSE 0 END`,id,p.sessionId,s.epoch_id,authority,s.rule_version_id,p.userId,s.category_id,at,at,cap==='appeal.write'?'APPEALS_DESK':'SEASON_ADMIN',taskId,cap==='appeal.write'?'APPEALS_DESK':'COMPETITION_CHIEF'),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
export async function receiveAppeal(db:Database,p:Principal,input:{kind:Kind;sourceId:string;teamId:string;representativeId:string;reasonCode:string;evidenceRef:string;taskId?:string},authority:Authority,now=new Date()){
 const s=await context(db,input.kind,input.sourceId);if(!s)throw Error('NOT_FOUND');
 if(!phaseAppealOpen({announcedAt:s.announced_at,appealUntil:s.appeal_until},now.toISOString()))throw Error('APPEAL_WINDOW_CLOSED');
 const g=await activeGuard(db,p,s,authority,'appeal.write',input.taskId??null,now);
 const team=(await db.query<{team_code:string}>(stmt(`SELECT t.team_code FROM team t JOIN roster_member m ON m.team_id=t.id AND m.season_id=t.season_id JOIN roster_review r ON r.id=m.review_id WHERE t.id=? AND t.season_id=? AND t.category_id=? AND t.roster_status='LOCKED' AND m.id=? AND r.decision='LOCKED' AND r.revision=(SELECT MAX(x.revision) FROM roster_review x WHERE x.submission_id=r.submission_id)`,input.teamId,s.season_id,s.category_id,input.representativeId)))[0];
 if(!team||!(JSON.parse(s.projection_json) as Array<{team_code?:string;teamCode?:string}>).some(x=>(x.team_code??x.teamCode)===team.team_code))throw Error('REPRESENTATIVE_OR_TEAM_SCOPE');
 const id=crypto.randomUUID(),at=now.toISOString();
 await db.batch([g.begin,stmt('INSERT INTO appeal VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',id,s.season_id,s.category_id,input.teamId,input.representativeId,input.kind==='ROUND_SCORE'?input.sourceId:null,input.kind==='ROUND_SCORE'?null:input.sourceId,input.kind,code(input.reasonCode),ref(input.evidenceRef),at,p.userId,s.epoch_id),await auditInsert({seasonId:s.season_id,epochId:s.epoch_id,actorId:p.userId,action:'APPEAL_RECEIVED',targetKind:'TEAM',targetId:input.teamId,priorRevision:0,newRevision:1,reasonCode:input.kind,at}),g.end]);
 return {id,receivedAt:at};
}
export async function decideAppeal(db:Database,p:Principal,appealId:string,input:{decision:'ACCEPTED'|'REJECTED';reasonCode:string;decisionRef:string;correctionRef?:string;taskId?:string},authority:Authority,now=new Date()){
 const a=(await db.query<{kind:Kind;round_announcement_id:string|null;phase_announcement_id:string|null;team_id:string;actor_id:string}>(stmt('SELECT * FROM appeal WHERE id=?',appealId)))[0];if(!a||a.actor_id===p.userId)throw Error('APPEAL_REVIEW_REQUIRED');const s=await context(db,a.kind,(a.round_announcement_id??a.phase_announcement_id)!);if(!s)throw Error('NOT_FOUND');
 const g=await activeGuard(db,p,s,authority,'appeal.review',input.taskId??null,now),id=crypto.randomUUID(),at=now.toISOString(),ops:Statement[]=[];
 let correction:string|null=null; if(input.decision==='ACCEPTED'){
  if(a.kind==='ROUND_SCORE'){const r=(await db.query<{id:string}>(stmt("SELECT id FROM round_correction_request WHERE id=? AND attempt_id=? AND state='OPEN'",input.correctionRef??'',s.attempt_id!)))[0];if(!r)throw Error('CORRECTION_REQUIRED');correction=r.id;}
  else if(a.kind!=='SOCIAL_OMISSION'){const component=a.kind==='RESEARCH_REPORT'?'REPORT':'PRESENTATION';const prior=(await db.query<{id:string}>(stmt("SELECT id FROM evaluation_approval WHERE team_id=? AND department='RESEARCH' AND component=? AND rule_version_id=? ORDER BY revision DESC LIMIT 1",a.team_id,component,s.rule_version_id)))[0];if(prior){correction=crypto.randomUUID();ops.push(stmt('INSERT INTO evaluation_correction_request VALUES(?,?,?,?,?,NULL)',correction,prior.id,id,p.userId,at))}else correction=ref(input.correctionRef??'');}
  else correction=ref(input.correctionRef??''); // verified receipt correction already tracked separately; never invent a score
 }else if(input.decision!=='REJECTED')throw Error('DECISION_REQUIRED');
 await db.batch([g.begin,stmt('INSERT INTO appeal_decision VALUES(?,?,?,?,?,?,?,?)',id,appealId,input.decision,code(input.reasonCode),ref(input.decisionRef),correction,p.userId,at),...ops,stmt('INSERT INTO internal_notice VALUES(?,?,?,?)',crypto.randomUUID(),id,a.team_id,at),await auditInsert({seasonId:s.season_id,epochId:s.epoch_id,actorId:p.userId,action:'APPEAL_DECIDED',targetKind:'TEAM',targetId:a.team_id,priorRevision:1,newRevision:2,reasonCode:input.decision,at}),g.end]);
 return {id,correctionRef:correction};
}
