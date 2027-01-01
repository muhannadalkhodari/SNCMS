import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {consentStatus} from '../registration/consent.ts';
type Context={id:string;season_id:string;category_id:string;code:string;timezone:string;event_day1:string|null;event_day2:string|null;review_id:string;submission_id:string;min_roster:number;registration_status:string;roster_status:string};
async function context(db:Database,teamId:string){
 return (await db.query<Context>(stmt(`SELECT t.id,t.season_id,t.category_id,c.code,c.min_roster,s.timezone,s.event_day1,s.event_day2,r.id review_id,r.submission_id,t.registration_status,t.roster_status
 FROM team t JOIN category c ON c.id=t.category_id AND c.season_id=t.season_id JOIN season s ON s.id=t.season_id
 JOIN roster_review r ON r.team_id=t.id AND r.season_id=t.season_id
 WHERE t.id=? AND r.decision='LOCKED' ORDER BY r.revision DESC LIMIT 1`,teamId)))[0]??null;
}
function dayDate(d:Date,tz:string){return new Intl.DateTimeFormat('sv-SE',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(d)}
function guard(t:Context,p:Principal,epoch:string,authority:'LOCAL'|'CLOUD',at:string,extra:string,args:readonly (string|number|null)[]){
 const id=crypto.randomUUID();
 return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM team t JOIN authority_epoch e ON e.season_id=t.season_id
 JOIN role_assignment ra ON ra.season_id=t.season_id AND ra.user_id=? JOIN session s ON s.id=? AND s.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id
 WHERE t.id=? AND t.season_id=? AND t.category_id=? AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND ra.role_code='RECEPTION' AND ra.state='ACTIVE' AND ra.task_id IS NULL
 AND (ra.category_id IS NULL OR ra.category_id=t.category_id) AND (ra.valid_until IS NULL OR ra.valid_until>?) AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE'
 AND t.roster_status='LOCKED' AND t.registration_status='ACCEPTED' AND (${extra})) THEN 1 ELSE 0 END`,id,p.userId,p.sessionId,t.id,t.season_id,t.category_id,epoch,authority,at,at,...args),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
export async function recordAttendance(db:Database,p:Principal,input:{teamId:string;day:1|2;subjectKind:'MEMBER'|'SUPERVISOR';subjectId:string;expectedRevision:number;state:'PRESENT'|'ABSENT'|'REVIEW_REQUIRED';checkType:'IN_PERSON'|'MANUAL_CORRECTION';reasonCode:string;epochId:string},authority:'LOCAL'|'CLOUD',now=new Date()){
 const t=await context(db,input.teamId);if(!t||!await permits(db,p,'attendance.write',{seasonId:t.season_id,categoryId:t.category_id},now))throw Error('NOT_FOUND');
 if(![1,2].includes(input.day)||!['MEMBER','SUPERVISOR'].includes(input.subjectKind)||!['PRESENT','ABSENT','REVIEW_REQUIRED'].includes(input.state)||!['IN_PERSON','MANUAL_CORRECTION'].includes(input.checkType))throw Error('INVALID_ATTENDANCE');
 const configured=input.day===1?t.event_day1:t.event_day2;
 if(!configured||dayDate(now,t.timezone)!==configured)throw Error('EVENT_DAY_REVIEW_REQUIRED');
 if(t.roster_status!=='LOCKED'||t.registration_status!=='ACCEPTED')throw Error('ROSTER_REVIEW_REQUIRED');
 const table=input.subjectKind==='MEMBER'?'roster_member':'supervisor_assignment';
 if(!(await db.query(stmt('SELECT id FROM '+table+' WHERE id=? AND team_id=? AND review_id=? AND season_id=?',input.subjectId,t.id,t.review_id,t.season_id))).length)throw Error('NOT_FOUND');
 const prior=(await db.query<{n:number}>(stmt('SELECT COALESCE(MAX(revision),0) n FROM attendance WHERE team_id=? AND roster_review_id=? AND event_day=? AND subject_kind=? AND subject_id=?',t.id,t.review_id,input.day,input.subjectKind,input.subjectId)))[0]?.n??0;
 if(prior!==input.expectedRevision)throw Error('STALE_ATTENDANCE');
 if(prior>0&&input.checkType!=='MANUAL_CORRECTION')throw Error('CORRECTION_REQUIRED');
 const at=now.toISOString(),id=crypto.randomUUID(),revision=prior+1,g=guard(t,p,input.epochId,authority,at,'(SELECT id FROM roster_review WHERE team_id=t.id AND decision=\'LOCKED\' ORDER BY revision DESC LIMIT 1)=? AND COALESCE((SELECT MAX(revision) FROM attendance WHERE team_id=t.id AND roster_review_id=? AND event_day=? AND subject_kind=? AND subject_id=?),0)=?',[t.review_id,t.review_id,input.day,input.subjectKind,input.subjectId,prior]);
 await db.batch([g.begin,stmt('INSERT INTO attendance(id,season_id,team_id,roster_review_id,event_day,subject_kind,subject_id,revision,state,check_type,reason_code,actor_id,checked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',id,t.season_id,t.id,t.review_id,input.day,input.subjectKind,input.subjectId,revision,input.state,input.checkType,input.reasonCode,p.userId,at),await auditInsert({seasonId:t.season_id,epochId:input.epochId,actorId:p.userId,action:'ATTENDANCE_RECORD',targetKind:'TEAM',targetId:t.id,priorRevision:prior,newRevision:revision,reasonCode:input.reasonCode,at}),g.end]);
 return {id,revision};
}
export async function confirmOriginal(db:Database,p:Principal,input:{teamId:string;ordinal:number;expectedRevision:number;originalPresent:boolean;epochId:string},authority:'LOCAL'|'CLOUD',now=new Date()){
 const t=await context(db,input.teamId);if(!t||!await permits(db,p,'consent.original',{seasonId:t.season_id,categoryId:t.category_id},now))throw Error('NOT_FOUND');
 const prior=(await db.query<{id:string;revision:number;file_id:string;template_version:string;signer_type:string;page1_signed:number;page2_signed:number;identity_verified:number;publication_consent:number}>(stmt('SELECT id,revision,file_id,template_version,signer_type,page1_signed,page2_signed,identity_verified,publication_consent FROM consent_record WHERE team_id=? AND submission_id=? AND member_ordinal=? ORDER BY revision DESC LIMIT 1',t.id,t.submission_id,input.ordinal)))[0];
 if(!prior||prior.revision!==input.expectedRevision||!(await consentStatus(db,t.submission_id))?.members.find(m=>m.ordinal===input.ordinal)?.digitalVerified)throw Error('CONSENT_REVIEW_REQUIRED');
 const at=now.toISOString(),id=crypto.randomUUID(),revision=prior.revision+1,g=guard(t,p,input.epochId,authority,at,'(SELECT MAX(revision) FROM consent_record WHERE team_id=t.id AND submission_id=? AND member_ordinal=?)=?',[t.submission_id,input.ordinal,prior.revision]);
 await db.batch([g.begin,stmt('INSERT INTO consent_record(id,season_id,team_id,submission_id,member_ordinal,revision,template_version,file_id,signer_type,page1_signed,page2_signed,identity_verified,publication_consent,original_checked,reviewer_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,t.season_id,t.id,t.submission_id,input.ordinal,revision,prior.template_version,prior.file_id,prior.signer_type,prior.page1_signed,prior.page2_signed,prior.identity_verified,prior.publication_consent,+input.originalPresent,p.userId,at),await auditInsert({seasonId:t.season_id,epochId:input.epochId,actorId:p.userId,action:'ORIGINAL_CHECK',targetKind:'TEAM',targetId:t.id,priorRevision:prior.revision,newRevision:revision,reasonCode:input.originalPresent?'ORIGINAL_VERIFIED':'ORIGINAL_MISSING',at}),g.end]);
 return {id,revision};
}
/** A field readiness indicator, not a disqualification or exception decision. */
export async function attendanceSummary(db:Database,teamId:string,day:1|2){
 const t=await context(db,teamId);if(!t)return null;
 const members=await db.query<{id:string;ordinal:number}>(stmt('SELECT id,ordinal FROM roster_member WHERE review_id=? AND team_id=? ORDER BY ordinal',t.review_id,t.id));
 const supervisor=(await db.query<{id:string}>(stmt('SELECT id FROM supervisor_assignment WHERE review_id=? AND team_id=?',t.review_id,t.id)))[0];
 const rows=await db.query<{subject_id:string;state:string}>(stmt(`SELECT a.subject_id,a.state FROM attendance a WHERE a.team_id=? AND a.roster_review_id=? AND a.event_day=? AND a.revision=(SELECT MAX(x.revision) FROM attendance x WHERE x.team_id=a.team_id AND x.roster_review_id=a.roster_review_id AND x.event_day=a.event_day AND x.subject_kind=a.subject_kind AND x.subject_id=a.subject_id)`,t.id,t.review_id,day));
 const map=new Map(rows.map(r=>[r.subject_id,r.state])),consents=await consentStatus(db,t.submission_id);
 const states=members.map(m=>({ordinal:m.ordinal,state:map.get(m.id)??'NOT_CHECKED',original:!!consents?.members.find(c=>c.ordinal===m.ordinal)?.originalVerified}));
 const present=states.filter(s=>s.state==='PRESENT').length,absent=states.filter(s=>s.state==='ABSENT').length;
 const reasons:string[]=[];
 if(![1,2].includes(day)||!(day===1?t.event_day1:t.event_day2))reasons.push('EVENT_DAY_UNSET');
 if(t.roster_status!=='LOCKED'||t.registration_status!=='ACCEPTED')reasons.push('ROSTER_REVIEW');
 if(present<t.min_roster)reasons.push(present===2?'TWO_PRESENT_REVIEW':'INSUFFICIENT_PRESENT_REVIEW');
 if(states.some(s=>s.state==='NOT_CHECKED'||s.state==='REVIEW_REQUIRED'))reasons.push('MEMBER_CHECK_PENDING');
 if(states.some(s=>s.state==='PRESENT'&&!s.original))reasons.push('MISSING_ORIGINAL');
 const supervisorState=supervisor?map.get(supervisor.id)??'NOT_CHECKED':'NOT_ASSIGNED';
 if(t.code==='SCHOOL'&&supervisorState!=='PRESENT')reasons.push('SCHOOL_SUPERVISOR_REVIEW');
 return {present,absent,pending:members.length-present-absent,supervisorState,members:states,reasons,status:reasons.length?'REVIEW_REQUIRED':'READY_FOR_INSPECTION'};
}
