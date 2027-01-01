import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {classifyDeadline,utcInstant,type SubmissionKind,type DeadlinePolicy} from './deadlines.ts';
const kinds:SubmissionKind[]=['PROFILE','ENGINEERING','RESEARCH_REPORT','RESEARCH_SLIDES','SOCIAL_C1','SOCIAL_C2','SOCIAL_C3','SOCIAL_C4'];
type Team={id:string;season_id:string;category_id:string;rule_version_id:string};
async function team(db:Database,id:string){return (await db.query<Team>(stmt('SELECT t.id,t.season_id,t.category_id,r.rule_version_id FROM team t JOIN season_current_rule r ON r.season_id=t.season_id WHERE t.id=?',id)))[0]??null}
function writeGuard(t:Team,p:Principal,role:'DELIVERY'|'SEASON_ADMIN',epoch:string,authority:'LOCAL'|'CLOUD',at:string,extra:string,args:readonly (string|number|null)[]){
 const id=crypto.randomUUID();
 return {start:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM team t JOIN season_current_rule cr ON cr.season_id=t.season_id AND cr.rule_version_id=? JOIN authority_epoch e ON e.season_id=t.season_id
 JOIN role_assignment ra ON ra.season_id=t.season_id AND ra.user_id=? JOIN session s ON s.id=? AND s.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id
 WHERE t.id=? AND t.season_id=? AND t.category_id=? AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND ra.role_code=? AND ra.state='ACTIVE' AND ra.task_id IS NULL
 AND (ra.category_id IS NULL OR ra.category_id=t.category_id) AND (ra.valid_until IS NULL OR ra.valid_until>?) AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE' AND (${extra})) THEN 1 ELSE 0 END`,id,t.rule_version_id,p.userId,p.sessionId,t.id,t.season_id,t.category_id,epoch,authority,role,at,at,...args),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
interface RevisionInput {teamId:string;kind:SubmissionKind;expectedRevision:number;epochId:string;sourceAt:string|null;timeProvenance:'PROVIDER_VERIFIED'|'MANUAL_EVIDENCE'|'UNVERIFIED';fileId:string|null;links:string[];evidenceRef:string}
/** Source timestamp/trust and evidence reference come from a trusted import/reviewer interface, not a browser assertion. */
export async function recordSubmission(db:Database,p:Principal,input:RevisionInput,authority:'LOCAL'|'CLOUD',now=new Date()){
 const t=await team(db,input.teamId);if(!t||!await permits(db,p,'submission.write',{seasonId:t.season_id,categoryId:t.category_id},now))throw Error('NOT_FOUND');
 if(!kinds.includes(input.kind)||input.sourceAt!==null&&!utcInstant(input.sourceAt)||!['PROVIDER_VERIFIED','MANUAL_EVIDENCE','UNVERIFIED'].includes(input.timeProvenance)||!/^[-A-Za-z0-9_]{1,160}$/.test(input.evidenceRef))throw Error('INVALID_SUBMISSION');
 if(input.timeProvenance!=='UNVERIFIED'&&input.sourceAt===null)throw Error('TIMESTAMP_EVIDENCE_REQUIRED');
 if(input.sourceAt&&Date.parse(input.sourceAt)>now.getTime())throw Error('SOURCE_TIME_FUTURE');
 if(input.links.length>20||input.links.some(s=>s.length>2048))throw Error('INVALID_LINKS');
 for(const l of input.links){const u=new URL(l);if(u.protocol!=='https:'||u.username||u.password||u.port)throw Error('INVALID_LINK')}
 if(!input.fileId&&input.links.length===0)throw Error('SUBMISSION_EVIDENCE_REQUIRED');
 if(input.kind==='ENGINEERING'&&(!input.fileId||!(await db.query(stmt("SELECT id FROM file_ref WHERE id=? AND season_id=? AND mime='application/pdf' AND classification='PRIVATE'",input.fileId,t.season_id))).length))throw Error('ENGINEERING_PDF_REQUIRED');
 if(input.fileId&&!(await db.query(stmt("SELECT id FROM file_ref WHERE id=? AND season_id=? AND classification IN('PRIVATE','INTERNAL')",input.fileId,t.season_id))).length)throw Error('INVALID_PRIVATE_FILE');
 const existing=(await db.query<{id:string;number:number}>(stmt('SELECT s.id,COALESCE(MAX(r.number),0) number FROM submission s LEFT JOIN submission_rev r ON r.submission_id=s.id WHERE s.team_id=? AND s.kind=? GROUP BY s.id',t.id,input.kind)))[0];
 if((existing?.number??0)!==input.expectedRevision)throw Error('STALE_SUBMISSION');
 const submissionId=existing?.id??crypto.randomUUID(),id=crypto.randomUUID(),number=input.expectedRevision+1,at=now.toISOString(),g=writeGuard(t,p,'DELIVERY',input.epochId,authority,at,'COALESCE((SELECT MAX(r.number) FROM submission s JOIN submission_rev r ON r.submission_id=s.id WHERE s.team_id=t.id AND s.kind=?),0)=?',[input.kind,input.expectedRevision]);
 await db.batch([g.start,...(!existing?[stmt('INSERT INTO submission(id,season_id,team_id,kind,created_at) VALUES(?,?,?,?,?)',submissionId,t.season_id,t.id,input.kind,at)]:[]),stmt('INSERT INTO submission_rev(id,season_id,submission_id,number,source_at,received_at,time_provenance,file_id,links_json,evidence_ref,rule_version_id,actor_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',id,t.season_id,submissionId,number,input.sourceAt,at,input.timeProvenance,input.fileId,JSON.stringify(input.links),input.evidenceRef,t.rule_version_id,p.userId),await auditInsert({seasonId:t.season_id,epochId:input.epochId,actorId:p.userId,action:'SUBMISSION_REVISION',targetKind:'SUBMISSION',targetId:submissionId,priorRevision:input.expectedRevision,newRevision:number,reasonCode:'EVIDENCE_RECORDED',at}),g.end]);
 return {submissionId,revisionId:id,revision:number};
}
export async function verifySubmission(db:Database,p:Principal,input:{revisionId:string;expectedRevision:number;epochId:string;accessibility:'VALID'|'INVALID'|'REVIEW_REQUIRED';boundary:DeadlinePolicy['boundary'];reasonCode:string;engineeringEvidence?:{pagesExcludingCover:number;contentVerified:boolean}},authority:'LOCAL'|'CLOUD',now=new Date()){
 const r=(await db.query<{id:string;team_id:string;season_id:string;kind:SubmissionKind;source_at:string|null;time_provenance:string;rule_version_id:string}>(stmt('SELECT r.id,s.team_id,s.season_id,s.kind,r.source_at,r.time_provenance,r.rule_version_id FROM submission_rev r JOIN submission s ON s.id=r.submission_id AND s.season_id=r.season_id WHERE r.id=?',input.revisionId)))[0];
 const t=r?await team(db,r.team_id):null;
 if(!r||!t||!await permits(db,p,'submission.review',{seasonId:t.season_id,categoryId:t.category_id},now))throw Error('NOT_FOUND');
 if(r.rule_version_id!==t.rule_version_id)throw Error('RULE_VERSION_REVIEW_REQUIRED');
 if(!['VALID','INVALID','REVIEW_REQUIRED'].includes(input.accessibility))throw Error('INVALID_VERIFICATION');
 const evidence=input.engineeringEvidence;
 const pages=r.kind==='ENGINEERING'&&evidence&&Number.isSafeInteger(evidence.pagesExcludingCover)&&evidence.pagesExcludingCover>0?evidence.pagesExcludingCover:null;
 const contentVerified=r.kind==='ENGINEERING'&&evidence?evidence.contentVerified===true:null;
 const accessibility=r.kind==='ENGINEERING'&&input.accessibility==='VALID'&&(!pages||pages<3||pages>15||!contentVerified)?'REVIEW_REQUIRED':input.accessibility;
 const milestones=await db.query<{kind:string;at_utc:string|null;category_id:string|null}>(stmt('SELECT kind,at_utc,category_id FROM milestone WHERE season_id=? AND rule_version_id=? AND (category_id IS NULL OR category_id=?)',t.season_id,t.rule_version_id,t.category_id));
 const date=(kind:string)=>milestones.find(m=>m.kind===kind&&m.category_id===t.category_id)?.at_utc??milestones.find(m=>m.kind===kind&&m.category_id===null)?.at_utc??null;
 const cutoff=r.kind==='SOCIAL_C3'||r.kind==='SOCIAL_C4'?date('DAY1_END'):date(r.kind);
 const result=classifyDeadline(r.source_at,r.time_provenance!=='UNVERIFIED',{kind:r.kind,cutoffUtc:cutoff,catchupEndUtc:date('DAY1_END'),boundary:input.boundary});
 const prior=(await db.query<{n:number}>(stmt('SELECT COALESCE(MAX(revision),0) n FROM submission_verification WHERE submission_rev_id=?',r.id)))[0]?.n??0;if(prior!==input.expectedRevision)throw Error('STALE_VERIFICATION');
 const id=crypto.randomUUID(),revision=prior+1,at=now.toISOString(),g=writeGuard(t,p,'SEASON_ADMIN',input.epochId,authority,at,'COALESCE((SELECT MAX(revision) FROM submission_verification WHERE submission_rev_id=?),0)=?',[r.id,prior]);
 await db.batch([g.start,stmt('INSERT INTO submission_verification(id,season_id,submission_rev_id,revision,reviewer_id,accessibility,deadline_status,completion_candidate,reason_code,checked_at,engineering_pages,engineering_content_verified) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',id,t.season_id,r.id,revision,p.userId,accessibility,result.status,accessibility==='VALID'&&result.completionCandidate?1:0,input.reasonCode,at,pages,contentVerified===null?null:+contentVerified),await auditInsert({seasonId:t.season_id,epochId:input.epochId,actorId:p.userId,action:'SUBMISSION_VERIFY',targetKind:'SUBMISSION_REV',targetId:r.id,priorRevision:prior,newRevision:revision,reasonCode:input.reasonCode,at}),g.end]);
 return {id,revision,status:result.status,completionCandidate:accessibility==='VALID'&&result.completionCandidate};
}
/** Only the latest verified accessible revision with an eligible deadline. No marks or publication. */
export async function latestValidSubmission(db:Database,submissionId:string){
 return (await db.query(stmt(`SELECT r.id,r.number,r.rule_version_id,v.deadline_status,v.completion_candidate FROM submission_rev r JOIN submission_verification v ON v.submission_rev_id=r.id AND v.season_id=r.season_id
 WHERE r.submission_id=? AND v.revision=(SELECT MAX(x.revision) FROM submission_verification x WHERE x.submission_rev_id=r.id)
 AND v.accessibility='VALID' AND v.completion_candidate=1 ORDER BY r.source_at DESC,r.number DESC LIMIT 1`,submissionId)))[0]??null;
}
