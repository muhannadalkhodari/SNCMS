import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {utcInstant} from '../operations/deadlines.ts';
type Authority='LOCAL'|'CLOUD';
type Decision='NO_ACTION'|'WARNING_CONFIRMED'|'DISQUALIFY'|'REINSTATE'|'REVIEW_REQUIRED';
type Event={id:string;team_id:string;kind:string;decision:Decision|null;prior_event_id:string|null;actor_id:string;created_at:string;occurred_at:string;reason_code:string;evidence_ref:string};
type Scope={season_id:string;category_id:string;epoch_id:string;rule_version_id:string};
async function scope(db:Database,teamId:string,authority:Authority){
 const s=(await db.query<Scope>(stmt("SELECT t.season_id,t.category_id,e.id epoch_id,r.rule_version_id FROM team t JOIN authority_epoch e ON e.season_id=t.season_id AND e.state='ACTIVE' JOIN season_current_rule r ON r.season_id=t.season_id WHERE t.id=? AND e.authority=?",teamId,authority)))[0];if(!s)throw Error('NOT_FOUND');return s;
}
export async function recordConduct(db:Database,p:Principal,teamId:string,input:{kind:'OBSERVATION'|'WARNING'|'COMMITTEE_DECISION'|'CORRECTION';decision?:Decision;priorEventId?:string;reasonCode:string;evidenceRef:string;occurredAt:string;committeeReviewed?:boolean;taskId?:string},authority:Authority,now=new Date()){
 const s=await scope(db,teamId,authority),at=now.toISOString(),committee=input.kind==='COMMITTEE_DECISION'||input.kind==='CORRECTION';
 if(!['OBSERVATION','WARNING','COMMITTEE_DECISION','CORRECTION'].includes(input.kind)||!utcInstant(input.occurredAt)||Date.parse(input.occurredAt)>now.getTime()||!/^[A-Z][A-Z0-9_]{2,63}$/.test(input.reasonCode)||!/^[A-Za-z0-9_-]{3,100}$/.test(input.evidenceRef))throw Error('INVALID_CONDUCT');
 if(!await permits(db,p,committee?'appeal.review':'appeal.write',{seasonId:s.season_id,categoryId:s.category_id,...(input.taskId?{taskId:input.taskId}:{})},now))throw Error('NOT_FOUND');
 if(committee){if(input.committeeReviewed!==true||!input.decision||!['NO_ACTION','WARNING_CONFIRMED','DISQUALIFY','REINSTATE','REVIEW_REQUIRED'].includes(input.decision)||!input.priorEventId)throw Error('COMMITTEE_REVIEW_REQUIRED')}
 else if(input.decision!==undefined||input.priorEventId!==undefined)throw Error('NO_AUTOMATIC_DECISION');
 const prior=input.priorEventId?(await db.query<Event>(stmt('SELECT * FROM conduct_event WHERE id=? AND team_id=?',input.priorEventId,teamId)))[0]:null;
 if(committee&&(!prior||prior.actor_id===p.userId||input.kind==='CORRECTION'&&!['COMMITTEE_DECISION','CORRECTION'].includes(prior.kind)||input.kind==='COMMITTEE_DECISION'&&!['OBSERVATION','WARNING'].includes(prior.kind)))throw Error('COMMITTEE_REVIEW_REQUIRED');
 const id=crypto.randomUUID(),g=crypto.randomUUID(),role=committee?'SEASON_ADMIN':'APPEALS_DESK',taskRole=committee?'COMPETITION_CHIEF':'APPEALS_DESK';
 await db.batch([stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM authority_epoch e JOIN season_current_rule cr ON cr.season_id=e.season_id JOIN role_assignment r ON r.season_id=e.season_id JOIN session ss ON ss.id=? AND ss.user_id=r.user_id JOIN user_account u ON u.id=r.user_id WHERE e.id=? AND e.authority=? AND e.state='ACTIVE' AND cr.rule_version_id=? AND r.user_id=? AND r.state='ACTIVE' AND (r.category_id IS NULL OR r.category_id=?) AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE' AND ((r.role_code=? AND r.task_id IS NULL) OR (r.role_code=? AND r.task_id=? AND EXISTS(SELECT 1 FROM scoped_task t WHERE t.id=r.task_id AND t.kind='APPEAL' AND t.state='ACTIVE')))) AND (? IS NULL OR NOT EXISTS(SELECT 1 FROM conduct_event WHERE prior_event_id=?)) THEN 1 ELSE 0 END`,g,p.sessionId,s.epoch_id,authority,s.rule_version_id,p.userId,s.category_id,at,at,role,taskRole,input.taskId??null,input.priorEventId??null,input.priorEventId??null),
 stmt('INSERT INTO conduct_event VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,s.season_id,s.category_id,teamId,s.epoch_id,s.rule_version_id,input.priorEventId??null,input.kind,input.decision??null,input.reasonCode,input.evidenceRef,p.userId,input.occurredAt,at),await auditInsert({seasonId:s.season_id,epochId:s.epoch_id,actorId:p.userId,action:'CONDUCT_RECORDED',targetKind:'TEAM',targetId:teamId,priorRevision:null,newRevision:null,reasonCode:input.reasonCode,at}),stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,kind:input.kind,decision:input.decision??null};
}
export async function conductEligibility(db:Database,teamId:string,ruleVersionId:string){
 const events=await db.query<Event>(stmt(`SELECT * FROM conduct_event e WHERE team_id=? AND rule_version_id=? AND NOT EXISTS(SELECT 1 FROM conduct_event n WHERE n.prior_event_id=e.id) ORDER BY created_at,id`,teamId,ruleVersionId));
 // A warning or observation alone can never exclude a team. Conflicting live decisions need committee review.
 if(events.some(e=>e.kind==='OBSERVATION'||e.kind==='WARNING'||e.decision==='REVIEW_REQUIRED'))return 'REVIEW_REQUIRED';
 if(events.some(e=>e.decision==='DISQUALIFY'))return events.some(e=>e.decision==='REINSTATE')?'REVIEW_REQUIRED':'DISQUALIFIED';
 return 'ELIGIBLE';
}
export async function readConduct(db:Database,p:Principal,teamId:string,authority:Authority,taskId?:string){
 const s=await scope(db,teamId,authority),target={seasonId:s.season_id,categoryId:s.category_id,...(taskId?{taskId}:{})};
 if(!await permits(db,p,'appeal.read',target)&&!await permits(db,p,'appeal.review',target))throw Error('NOT_FOUND');
 return db.query<Event>(stmt('SELECT id,team_id,kind,decision,prior_event_id,actor_id,created_at,occurred_at,reason_code,evidence_ref FROM conduct_event WHERE team_id=? AND rule_version_id=? ORDER BY occurred_at,created_at,id',teamId,s.rule_version_id));
}
