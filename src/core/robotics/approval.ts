import {stmt,type Database,type Statement} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {auditInsert} from '../access/audit.ts';
import {authorizeReconciliation,deriveMatch} from './reconciliation.ts';
import {stageRoundAnnouncement} from '../evaluation/appeals.ts';
type Approval={id:string;revision:number;match_id:string;input_digest:string};
type Correction={id:string;prior_approval_id:string|null;state:string};
const reason=(x:string)=>{if(typeof x!=='string'||!/^[A-Z0-9_]{3,64}$/.test(x))throw Error('REASON_REQUIRED');return x};
async function currentApproval(db:Database,attemptId:string){return (await db.query<Approval>(stmt('SELECT id,revision,match_id,input_digest FROM round_approval WHERE attempt_id=? ORDER BY revision DESC LIMIT 1',attemptId)))[0]??null}
async function openCorrection(db:Database,attemptId:string){return (await db.query<Correction>(stmt("SELECT id,prior_approval_id,state FROM round_correction_request WHERE attempt_id=? AND state='OPEN'",attemptId)))[0]??null}
function chiefGuard(a:{id:string;epoch_id:string;season_id:string;category_id:string},p:Principal,taskId:string,authority:string,at:string,expectedApproval:number,correctionId:string|null){
 const id=crypto.randomUUID();
 return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM round_attempt a JOIN round_task_link l ON l.round_id=a.round_id AND l.season_id=a.season_id AND l.category_id=a.category_id JOIN scoped_task t ON t.id=l.task_id AND t.state='ACTIVE' JOIN role_assignment r ON r.task_id=t.id AND r.category_id=a.category_id AND r.season_id=a.season_id AND r.user_id=? JOIN session s ON s.id=? AND s.user_id=r.user_id JOIN user_account u ON u.id=r.user_id JOIN authority_epoch e ON e.id=a.epoch_id AND e.season_id=a.season_id
 WHERE a.id=? AND a.state='ENDED' AND e.state='ACTIVE' AND e.authority=? AND t.id=? AND r.role_code='COMPETITION_CHIEF' AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE'
 AND EXISTS(SELECT 1 FROM season_current_rule cr WHERE cr.season_id=a.season_id AND cr.rule_version_id=a.rule_version_id) AND COALESCE((SELECT MAX(revision) FROM round_approval WHERE attempt_id=a.id),0)=? AND COALESCE((SELECT id FROM round_correction_request WHERE attempt_id=a.id AND state='OPEN'),'')=?
 ) THEN 1 ELSE 0 END`,id,p.userId,p.sessionId,a.id,authority,taskId,at,at,expectedApproval,correctionId??''),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
export async function chiefRoundContext(db:Database,p:Principal,taskId:string,authority:'LOCAL'|'CLOUD'){
 const l=(await db.query<{id:string}>(stmt("SELECT a.id FROM round_task_link l JOIN round_attempt a ON a.round_id=l.round_id AND a.season_id=l.season_id AND a.category_id=l.category_id WHERE l.task_id=? AND a.state<>'VOID'",taskId)))[0];
 if(!l)throw Error('NOT_FOUND');const {a}=await authorizeReconciliation(db,p,taskId,l.id,authority,true);
 const {result:match,heads}=await deriveMatch(db,a); const evidence=match.missing.length===0?heads.map(h=>({role:h.role,revisionId:h.card_rev_id,shared:JSON.parse(h.shared_json!),teams:JSON.parse(h.team_json!)})):null;
 const approval=await currentApproval(db,a.id),correction=await openCorrection(db,a.id);
 const announcement=approval?(await db.query<{announced_at:string;appeal_until:string}>(stmt('SELECT announced_at,appeal_until FROM round_announcement WHERE approval_id=?',approval.id)))[0]??null:null;
 const teams=await db.query(stmt('SELECT rs.slot,t.team_code,coalesce(t.final_name,t.initial_name) team_name FROM round_slot rs JOIN team t ON t.id=rs.team_id WHERE rs.round_id=? ORDER BY rs.slot',a.round_id)),
 draw=await db.query(stmt('SELECT p.piece_code pieceCode,p.kind,f.code positionCode FROM draw_piece p JOIN field_position f ON f.id=p.position_id WHERE p.draw_id=? ORDER BY p.piece_code',a.draw_id));
 const attempt=(await db.query<{attempt_no:number}>(stmt('SELECT attempt_no FROM round_attempt WHERE id=?',a.id)))[0]!;
 return {taskId,attemptId:a.id,roundId:a.round_id,attemptNo:attempt.attempt_no,epochId:a.epoch_id,attemptState:a.state,match,approval,correction,announcement,evidence,teams,draw,canRetry:!approval};
}
export async function requestCorrection(db:Database,p:Principal,taskId:string,attemptId:string,input:{reasonCode:string;decisionRef:string;reviewedOutsideSystem:boolean;expectedApprovalRevision:number},authority:'LOCAL'|'CLOUD',now=new Date()){
 const {a}=await authorizeReconciliation(db,p,taskId,attemptId,authority,true);if(a.state!=='ENDED'||input.reviewedOutsideSystem!==true)throw Error('OUTSIDE_REVIEW_REQUIRED');
 reason(input.reasonCode);if(typeof input.decisionRef!=='string'||!/^[A-Za-z0-9_-]{3,80}$/.test(input.decisionRef))throw Error('DECISION_REFERENCE_REQUIRED');
 const approval=await currentApproval(db,a.id),open=await openCorrection(db,a.id);if(open||(approval?.revision??0)!==input.expectedApprovalRevision)throw Error('CORRECTION_STALE');
 const {result}=await deriveMatch(db,a);const at=now.toISOString(),id=crypto.randomUUID(),g=chiefGuard(a,p,taskId,authority,at,input.expectedApprovalRevision,null);
 await db.batch([g.begin,stmt('INSERT INTO round_correction_request(id,attempt_id,prior_approval_id,match_id,state,requested_by,reason_code,decision_ref,created_at) VALUES(?,?,?,?,?,?,?,?,?)',id,a.id,approval?.id??null,result.matchId,'OPEN',p.userId,input.reasonCode,input.decisionRef,at),await auditInsert({seasonId:a.season_id,epochId:a.epoch_id,actorId:p.userId,action:'ROUND_CORRECTION_REQUEST',targetKind:'ROUND_ATTEMPT',targetId:a.id,priorRevision:input.expectedApprovalRevision,newRevision:input.expectedApprovalRevision,reasonCode:input.reasonCode,at}),g.end]);
 return {id,state:'OPEN'};
}
export async function approveRound(db:Database,p:Principal,taskId:string,attemptId:string,input:{matchId:string;matchRevision:number;inputDigest:string;expectedApprovalRevision:number;reasonCode:string;announce?:boolean},authority:'LOCAL'|'CLOUD',now=new Date()){
 const {a}=await authorizeReconciliation(db,p,taskId,attemptId,authority,true);if(a.state!=='ENDED')throw Error('ATTEMPT_NOT_ENDED');reason(input.reasonCode);
 const {result,heads}=await deriveMatch(db,a);if(result.status!=='MATCHED'||!result.breakdown||!result.matchId||result.matchId!==input.matchId||result.revision!==input.matchRevision||result.inputDigest!==input.inputDigest||result.breakdown.some(x=>x.score===null))throw Error('MATCH_NOT_CURRENT');
 const prior=await currentApproval(db,a.id),correction=await openCorrection(db,a.id);
 if((prior?.revision??0)!==input.expectedApprovalRevision||prior&&(!correction||correction.prior_approval_id!==prior.id||prior.input_digest===result.inputDigest))throw Error('APPROVAL_STALE_OR_CORRECTION_REQUIRED');
 const submitted=await db.query<{author_id:string;id:string}>(stmt('SELECT v.author_id,v.id FROM match_card_ref ref JOIN judge_card_rev v ON v.id=ref.card_rev_id WHERE ref.match_id=?',result.matchId));
 if(submitted.length!==heads.length||submitted.some(s=>s.author_id===p.userId)||!heads.every(h=>submitted.some(s=>s.id===h.card_rev_id)))throw Error('APPROVER_OR_REFERENCE_INVALID');
 const slots=await db.query<{id:string;slot:string;count_in_ranking:number;team_code:string}>(stmt('SELECT rs.id,rs.slot,rs.count_in_ranking,t.team_code FROM round_slot rs JOIN team t ON t.id=rs.team_id AND t.season_id=rs.season_id WHERE rs.round_id=? AND rs.season_id=?',a.round_id,a.season_id));
 if(slots.length!==result.breakdown.length||!result.breakdown.every(b=>slots.some(s=>s.slot===b.slot)))throw Error('SCORE_SLOT_SCOPE');
 const at=now.toISOString(),id=crypto.randomUUID(),rev=input.expectedApprovalRevision+1,g=chiefGuard(a,p,taskId,authority,at,input.expectedApprovalRevision,correction?.id??null),commands:Statement[]=[g.begin];
 const mg=crypto.randomUUID();commands.push(stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM shared_match_rev m WHERE m.id=? AND m.attempt_id=? AND m.rev=? AND m.input_digest=? AND m.status='MATCHED') AND (SELECT COUNT(*) FROM round_judge_assignment WHERE attempt_id=? AND state='ACTIVE')=? THEN 1 ELSE 0 END`,mg,result.matchId,a.id,input.matchRevision,input.inputDigest,a.id,heads.length),stmt('DELETE FROM write_guard WHERE id=?',mg));
 for(const h of heads){const sign=crypto.randomUUID();commands.push(stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM round_judge_assignment j WHERE j.id=? AND j.attempt_id=? AND j.state='ACTIVE' AND
 COALESCE((SELECT v.id FROM judge_card c JOIN judge_card_rev v ON v.card_id=c.id WHERE c.assignment_id=j.id AND v.state='SUBMITTED' ORDER BY v.num DESC LIMIT 1),'')=?) THEN 1 ELSE 0 END`,sign,h.assignment_id,a.id,h.card_rev_id??''),stmt('DELETE FROM write_guard WHERE id=?',sign));}
 commands.push(stmt('INSERT INTO round_approval(id,attempt_id,match_id,revision,input_digest,approver_id,reason_code,created_at) VALUES(?,?,?,?,?,?,?,?)',id,a.id,result.matchId,rev,result.inputDigest,p.userId,input.reasonCode,at));
 for(const b of result.breakdown){const slot=slots.find(s=>s.slot===b.slot)!;commands.push(stmt('INSERT INTO round_score_rev(id,approval_id,round_slot_id,slot,score,violation_count,count_in_ranking,breakdown_json) VALUES(?,?,?,?,?,?,?,?)',crypto.randomUUID(),id,slot.id,b.slot,b.score!,b.violations,slot.count_in_ranking,JSON.stringify(b)))}
 if(input.announce){
  const first=(await db.query<{appeal_until:string}>(stmt('SELECT appeal_until FROM round_announcement WHERE attempt_id=? ORDER BY revision LIMIT 1',a.id)))[0];
  const projection=result.breakdown.map(b=>({team_code:slots.find(s=>s.slot===b.slot)!.team_code,score:b.score!})).sort((x,y)=>x.team_code.localeCompare(y.team_code));
  commands.push(stmt('INSERT INTO round_announcement VALUES(?,?,?,?,?,?,?,?)',crypto.randomUUID(),a.id,id,rev,JSON.stringify(projection),at,first?.appeal_until??new Date(now.getTime()+600_000).toISOString(),p.userId),
   await auditInsert({seasonId:a.season_id,epochId:a.epoch_id,actorId:p.userId,action:'ROUND_ANNOUNCED',targetKind:'ROUND',targetId:a.round_id,priorRevision:rev-1,newRevision:rev,reasonCode:'INTERNAL_ANNOUNCEMENT',at}));
 }
 if(correction)commands.push(stmt("UPDATE round_correction_request SET state='CLOSED',closed_at=? WHERE id=? AND state='OPEN'",at,correction.id));
 commands.push(await auditInsert({seasonId:a.season_id,epochId:a.epoch_id,actorId:p.userId,action:'ROUND_SCORE_APPROVED',targetKind:'ROUND_ATTEMPT',targetId:a.id,priorRevision:input.expectedApprovalRevision,newRevision:rev,reasonCode:input.reasonCode,at}),g.end);
 await db.batch(commands);
 return {approvalId:id,revision:rev,status:'APPROVED',scoreCount:result.breakdown.length};
}
export async function announceApprovedRound(db:Database,p:Principal,taskId:string,attemptId:string,revision:number,authority:'LOCAL'|'CLOUD',now=new Date()){
 return stageRoundAnnouncement(db,p,taskId,attemptId,authority,now,revision);
}
/** Effective private approval is hidden while a correction remains open or attempt void. Publication is separate. */
export async function readEffectiveRoundScore(db:Database,attemptId:string){
 const approved=await currentApproval(db,attemptId);if(!approved||await openCorrection(db,attemptId))return null;
 if(!(await db.query(stmt("SELECT id FROM round_attempt WHERE id=? AND state='ENDED'",attemptId))).length)return null;
 return db.query(stmt('SELECT slot,score,violation_count,count_in_ranking FROM round_score_rev WHERE approval_id=? ORDER BY slot',approved.id));
}
