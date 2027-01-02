import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {stmt,type Database,type Statement} from '../db/port.ts';
import {decryptPayload,encryptPayload,type ImportKeys} from './crypto.ts';
import {consentGuard,consentStatus} from './consent.ts';
import {hasVerifiedPayment} from './payment.ts';
import {assessRoster,type VerifiedEvidence} from './eligibility.ts';
import type {RosterPayload} from './form2.ts';
type Stored={team_id:string;season_id:string;category_id:string;category_code:'SCHOOL'|'UNI';min_roster:number;max_roster:number;age_ref_date:string|null;rule_version_id:string|null;revision:number;roster_status:string;registration_status:string;submission_id:string;submission_state:string;source_key:string;identity_key:string;fingerprint:string;encrypted_payload:string};
async function load(db:Database,submissionId:string){
  return (await db.query<Stored>(stmt(`SELECT t.id team_id,t.season_id,t.category_id,c.code category_code,c.min_roster,c.max_roster,s.age_ref_date,sc.rule_version_id,t.revision,t.roster_status,t.registration_status,rs.id submission_id,rs.state submission_state,r.source_key,r.identity_key,r.fingerprint,r.encrypted_payload
    FROM roster_submission rs JOIN team t ON t.id=rs.team_id AND t.season_id=rs.season_id JOIN category c ON c.id=t.category_id AND c.season_id=t.season_id
    JOIN season s ON s.id=t.season_id LEFT JOIN season_current_rule sc ON sc.season_id=s.id
    JOIN registration_response r ON r.id=rs.response_id AND r.season_id=rs.season_id WHERE rs.id=?`,submissionId)))[0]??null;
}
function writeScopeGuard(r:Stored,principal:Principal,epochId:string,now:string,role:'SEASON_ADMIN'|'REGISTRATION',expected:number){
  const id=crypto.randomUUID();
  const check=stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(
    SELECT 1 FROM team t JOIN authority_epoch e ON e.season_id=t.season_id
    JOIN season_current_rule sc ON sc.season_id=t.season_id AND sc.rule_version_id=?
    JOIN role_assignment ra ON ra.season_id=t.season_id AND ra.user_id=?
    JOIN session s ON s.id=? AND s.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id
    WHERE t.id=? AND t.season_id=? AND t.category_id=? AND t.revision=? AND e.id=? AND e.state='ACTIVE'
    AND ra.role_code=? AND ra.state='ACTIVE' AND ra.task_id IS NULL AND (ra.category_id IS NULL OR ra.category_id=t.category_id)
    AND (ra.valid_until IS NULL OR ra.valid_until>?) AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE') THEN 1 ELSE 0 END`,id,r.rule_version_id,principal.userId,principal.sessionId,r.team_id,r.season_id,r.category_id,expected,epochId,role,now,now);
  return {check,finish:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
/** Review-only API helper for trusted verified evidence; never accept assertions from the browser as proof. */
export async function reviewRoster(db:Database,keys:ImportKeys,principal:Principal,input:{submissionId:string;expectedTeamRevision:number;epochId:string;evidence:VerifiedEvidence;fileId?:string},now=new Date()){
  const r=await load(db,input.submissionId);
  if(!r||!await permits(db,principal,'registration.review',{seasonId:r.season_id,categoryId:r.category_id},now))throw Error('NOT_FOUND');
  if(!r.age_ref_date||!r.rule_version_id)throw Error('RULE_REVIEW_REQUIRED');
  if(['REJECTED','WITHDRAWN'].includes(r.registration_status)||r.roster_status==='LOCKED'||r.submission_state!=='SUBMITTED'||r.revision!==input.expectedTeamRevision)throw Error('STALE_ROSTER');
  if(input.fileId&&!(await db.query(stmt("SELECT file_id FROM private_product_evidence WHERE file_id=? AND season_id=? AND team_id=? AND purpose='ROSTER'",input.fileId,r.season_id,r.team_id))).length)throw Error('EVIDENCE_REQUIRED');
  const data=await decryptPayload(keys,[r.season_id,r.source_key,r.identity_key,r.fingerprint].join(':'),r.encrypted_payload) as RosterPayload;
  const assessment=assessRoster(data,{category:r.category_code,ageRefDate:r.age_ref_date,minRoster:r.min_roster,maxRoster:r.max_roster},input.evidence);
  const at=now.toISOString(),reviewId=crypto.randomUUID(),revision=r.revision+1;
  const g=writeScopeGuard(r,principal,input.epochId,at,'SEASON_ADMIN',r.revision);
  const audit=await auditInsert({seasonId:r.season_id,epochId:input.epochId,actorId:principal.userId,action:'ROSTER_REVIEW',targetKind:'TEAM',targetId:r.team_id,priorRevision:r.revision,newRevision:revision,reasonCode:assessment.status,at});
  await db.batch([g.check,stmt('INSERT INTO roster_review(id,season_id,team_id,submission_id,revision,decision,reason_codes,reviewer_id,rule_version_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',reviewId,r.season_id,r.team_id,r.submission_id,revision,assessment.status,JSON.stringify(assessment.reasons),principal.userId,r.rule_version_id,at),
    ...(input.fileId?[stmt('INSERT INTO roster_review_evidence VALUES(?,?)',reviewId,input.fileId)]:[]),stmt("UPDATE team SET roster_status='REVIEW',revision=? WHERE id=? AND season_id=? AND revision=?",revision,r.team_id,r.season_id,r.revision),audit,g.finish]);
  return {reviewId,teamRevision:revision,...assessment};
}
/** Explicit lock by an authorized reviewer of the very latest eligible review.
 * Finance and signed consent are both checked from persisted verified ledgers; there is deliberately no HTTP approval route until their persisted gates exist. */
export async function lockRoster(db:Database,keys:ImportKeys,principal:Principal,input:{submissionId:string;reviewId:string;expectedTeamRevision:number;epochId:string},now=new Date()){
  const r=await load(db,input.submissionId);
  if(!r||!await permits(db,principal,'registration.review',{seasonId:r.season_id,categoryId:r.category_id},now))throw Error('NOT_FOUND');
  if(!await hasVerifiedPayment(db,r.team_id,r.season_id)||!(await consentStatus(db,r.submission_id))?.digitalComplete)throw Error('PREREQUISITES_REQUIRED');
  const reviewed=(await db.query<{id:string;decision:string;revision:number;rule_version_id:string}>(stmt('SELECT id,decision,revision,rule_version_id FROM roster_review WHERE submission_id=? ORDER BY revision DESC LIMIT 1',r.submission_id)))[0];
  if(!reviewed||reviewed.id!==input.reviewId||reviewed.decision!=='ELIGIBLE'||reviewed.revision!==r.revision||reviewed.rule_version_id!==r.rule_version_id||r.revision!==input.expectedTeamRevision||r.roster_status!=='REVIEW'||r.submission_state!=='SUBMITTED'||!r.rule_version_id)throw Error('LOCK_REVIEW_REQUIRED');
  const payload=await decryptPayload(keys,[r.season_id,r.source_key,r.identity_key,r.fingerprint].join(':'),r.encrypted_payload) as RosterPayload;
  const reviewId=crypto.randomUUID(),revision=r.revision+1,at=now.toISOString();
  const g=writeScopeGuard(r,principal,input.epochId,at,'SEASON_ADMIN',r.revision);
  const financeGuardId=crypto.randomUUID(),consentGuardId=crypto.randomUUID();
  const commands:Statement[]=[g.check,stmt("INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN (SELECT status FROM payment WHERE team_id=? AND season_id=? ORDER BY review_revision DESC LIMIT 1) IN('CONFIRMED','EXCEPTION') THEN 1 ELSE 0 END",financeGuardId,r.team_id,r.season_id),consentGuard(r.submission_id,consentGuardId),stmt('INSERT INTO roster_review(id,season_id,team_id,submission_id,revision,decision,reason_codes,reviewer_id,rule_version_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',reviewId,r.season_id,r.team_id,r.submission_id,revision,'LOCKED','[]',principal.userId,r.rule_version_id,at)];
  for(const [index,member] of payload.members.entries()){
    const id=crypto.randomUUID();commands.push(stmt('INSERT INTO roster_member(id,season_id,team_id,review_id,ordinal,encrypted_member,created_at) VALUES(?,?,?,?,?,?,?)',id,r.season_id,r.team_id,reviewId,index+1,await encryptPayload(keys,[r.season_id,r.team_id,reviewId,id].join(':'),member),at));
  }
  if(payload.supervisor){const id=crypto.randomUUID();commands.push(stmt('INSERT INTO supervisor_assignment(id,season_id,team_id,review_id,encrypted_supervisor,created_at) VALUES(?,?,?,?,?,?)',id,r.season_id,r.team_id,reviewId,await encryptPayload(keys,[r.season_id,r.team_id,reviewId,id].join(':'),payload.supervisor),at));}
  commands.push(stmt("UPDATE roster_submission SET state='ACCEPTED',revision=revision+1 WHERE id=? AND state='SUBMITTED'",r.submission_id),stmt("UPDATE team SET final_name=COALESCE(?,initial_name),roster_status='LOCKED',registration_status='ACCEPTED',revision=? WHERE id=? AND revision=?",payload.finalName,revision,r.team_id,r.revision),await auditInsert({seasonId:r.season_id,epochId:input.epochId,actorId:principal.userId,action:'ROSTER_LOCK',targetKind:'TEAM',targetId:r.team_id,priorRevision:r.revision,newRevision:revision,reasonCode:'APPROVED_REVIEW',at}),stmt('DELETE FROM write_guard WHERE id=?',financeGuardId),stmt('DELETE FROM write_guard WHERE id=?',consentGuardId),g.finish);
  await db.batch(commands);
  return {reviewId,teamRevision:revision};
}
export async function requestRosterChange(db:Database,keys:ImportKeys,principal:Principal,input:{submissionId:string;expectedTeamRevision:number;epochId:string;kind:'ROSTER'|'SUPERVISOR'|'NAME';proposal:Record<string,unknown>;reasonCode:string},now=new Date()){
  const r=await load(db,input.submissionId);
  if(!r||!await permits(db,principal,'registration.write',{seasonId:r.season_id,categoryId:r.category_id},now))throw Error('NOT_FOUND');
  if(r.roster_status!=='LOCKED'||r.revision!==input.expectedTeamRevision)throw Error('STALE_ROSTER');
  if(JSON.stringify(input.proposal).length>32_000)throw Error('PROPOSAL_TOO_LARGE');
  const id=crypto.randomUUID(),at=now.toISOString(),g=writeScopeGuard(r,principal,input.epochId,at,'REGISTRATION',r.revision);
  await db.batch([g.check,stmt('INSERT INTO change_request(id,season_id,team_id,from_revision,kind,encrypted_proposal,reason_code,status,requested_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',id,r.season_id,r.team_id,r.revision,input.kind,await encryptPayload(keys,[r.season_id,r.team_id,id].join(':'),input.proposal),input.reasonCode,'PENDING',principal.userId,at),await auditInsert({seasonId:r.season_id,epochId:input.epochId,actorId:principal.userId,action:'ROSTER_CHANGE_REQUEST',targetKind:'TEAM',targetId:r.team_id,priorRevision:r.revision,newRevision:r.revision,reasonCode:input.reasonCode,at}),g.finish]);
  return id; // reviewed separate revision; never overwrite accepted roster
}
