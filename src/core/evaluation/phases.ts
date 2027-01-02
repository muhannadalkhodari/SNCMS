import {selectedMaterial} from './material.ts';
import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {sha256} from '../auth/crypto.ts';
import {utcInstant} from '../operations/deadlines.ts';
import {display,fromExact,type Exact} from './exact.ts';
export type Phase='RESEARCH_PARTIAL'|'SOCIAL_COUNT';
export interface PhaseScope{seasonId:string;categoryId:string;ruleVersionId:string;epochId:string}
export function researchAnnouncementWindow(dayStart:string|null,dayEnd:string|null,announcedAt:string){
 if(!utcInstant(dayStart)||!utcInstant(dayEnd)||!utcInstant(announcedAt))throw Error('EVENT_PHASE_UNSET');
 const time=Date.parse(announcedAt),start=Date.parse(dayStart),end=Date.parse(dayEnd);
 if(time<start||time>end-3_600_000)throw Error('RESEARCH_PHASE_REVIEW_REQUIRED');
 return {announcedAt,appealUntil:dayEnd};
}
export async function phaseMilestone(db:Database,s:PhaseScope,kind:string){
 const rows=await db.query<{category_id:string|null;at_utc:string|null}>(stmt('SELECT category_id,at_utc FROM milestone WHERE season_id=? AND rule_version_id=? AND kind=? AND (category_id IS NULL OR category_id=?)',s.seasonId,s.ruleVersionId,kind,s.categoryId));
 const specific=rows.find(r=>r.category_id===s.categoryId);return specific?specific.at_utc:rows.find(r=>r.category_id===null)?.at_utc??null;
}
export async function researchPartialProjection(db:Database,s:PhaseScope){
 const teams=await db.query<{id:string;team_code:string;team_name:string}>(stmt("SELECT id,team_code,COALESCE(final_name,initial_name) team_name FROM team WHERE season_id=? AND category_id=? AND registration_status='ACCEPTED' ORDER BY team_code,id",s.seasonId,s.categoryId));
 const allMarks=await db.query<{team_id:string;component:'REPORT'|'PRESENTATION';id:string;score_n:string;score_d:string;submission_rev_id:string|null}>(stmt(`SELECT e.team_id,e.component,e.id,e.score_n,e.score_d,e.submission_rev_id FROM evaluation_approval e WHERE e.season_id=? AND e.category_id=? AND e.department='RESEARCH' AND e.component IN('REPORT','PRESENTATION') AND e.rule_version_id=? AND NOT EXISTS(SELECT 1 FROM evaluation_correction_request c WHERE c.prior_approval_id=e.id AND c.closed_at IS NULL) AND revision=(SELECT MAX(x.revision) FROM evaluation_approval x WHERE x.team_id=e.team_id AND x.department=e.department AND x.component=e.component AND x.rule_version_id=e.rule_version_id)`,s.seasonId,s.categoryId,s.ruleVersionId));
 const marks:typeof allMarks=[];for(const m of allMarks){if(!m.submission_rev_id){marks.push(m);continue}const material=await selectedMaterial(db,s.seasonId,m.team_id,s.ruleVersionId,m.component);if(material.state==='AVAILABLE'&&material.row?.id===m.submission_rev_id)marks.push(m)}
 const projection=teams.map(t=>{
  const mark=(component:'REPORT'|'PRESENTATION')=>{const m=marks.find(x=>x.team_id===t.id&&x.component===component);return m?display(fromExact({numerator:m.score_n,denominator:m.score_d})):null};
  // Null denotes unresolved/missing, never a zero; only allowed competition labels and marks.
  return {teamCode:t.team_code,teamName:t.team_name,report:mark('REPORT'),presentation:mark('PRESENTATION')};
 });
 return {projection,source:marks.map(m=>[m.team_id,m.component,m.id,m.score_n,m.score_d]).sort((a,b)=>a.join(':').localeCompare(b.join(':')))};
}
export async function recordPhaseAnnouncement(db:Database,p:Principal,s:PhaseScope,phase:Phase,expectedRevision:number,projection:unknown,source:unknown,window:{announcedAt:string;appealUntil:string},authority:'LOCAL'|'CLOUD',now=new Date(),expectedAuditCount?:number){
 if(!await permits(db,p,'publication.approve',{seasonId:s.seasonId,categoryId:s.categoryId},now))throw Error('NOT_FOUND');
 const prior=(await db.query<{revision:number;appeal_until:string;announced_at:string}>(stmt('SELECT revision,appeal_until,announced_at FROM phase_announcement WHERE season_id=? AND category_id=? AND phase=? ORDER BY revision DESC LIMIT 1',s.seasonId,s.categoryId,phase)))[0];
 if((prior?.revision??0)!==expectedRevision)throw Error('PHASE_STALE');
 // A revised snapshot never silently extends the original appeal window.
 if(prior&&prior.appeal_until!==window.appealUntil)throw Error('APPEAL_WINDOW_CHANGE_REVIEW');
 const id=crypto.randomUUID(),g=crypto.randomUUID(),at=now.toISOString(),rev=expectedRevision+1,digest=await sha256(JSON.stringify([phase,s,projection,source,window]));
 await db.batch([stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM category c JOIN season_current_rule cr ON cr.season_id=c.season_id JOIN authority_epoch e ON e.season_id=c.season_id JOIN role_assignment r ON r.season_id=c.season_id AND r.user_id=? JOIN session ss ON ss.id=? AND ss.user_id=r.user_id JOIN user_account u ON u.id=r.user_id
 WHERE c.id=? AND c.season_id=? AND cr.rule_version_id=? AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND r.role_code='SEASON_ADMIN' AND (r.category_id IS NULL OR r.category_id=c.id) AND r.task_id IS NULL AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE'
 AND COALESCE((SELECT MAX(revision) FROM phase_announcement WHERE season_id=c.season_id AND category_id=c.id AND phase=?),0)=? AND (? IS NULL OR (SELECT COUNT(*) FROM audit_event WHERE season_id=c.season_id)=?)) THEN 1 ELSE 0 END`,g,p.userId,p.sessionId,s.categoryId,s.seasonId,s.ruleVersionId,s.epochId,authority,at,at,phase,expectedRevision,expectedAuditCount??null,expectedAuditCount??null),
 stmt('INSERT INTO phase_announcement(id,season_id,category_id,rule_version_id,phase,revision,input_digest,projection_json,announced_at,appeal_until,epoch_id,approver_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',id,s.seasonId,s.categoryId,s.ruleVersionId,phase,rev,digest,JSON.stringify(projection),window.announcedAt,window.appealUntil,s.epochId,p.userId,at),
 await auditInsert({seasonId:s.seasonId,epochId:s.epochId,actorId:p.userId,action:'PHASE_ANNOUNCEMENT',targetKind:'CATEGORY',targetId:s.categoryId,priorRevision:expectedRevision,newRevision:rev,reasonCode:phase,at}),stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,revision:rev,digest,phase,...window};
}
/** Internal synthetic release record; never transmits to the actual public site. */
export async function stageResearchPartial(db:Database,p:Principal,s:PhaseScope,expectedRevision:number,authority:'LOCAL'|'CLOUD',now=new Date()){
 const audit=(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',s.seasonId)))[0]!.n;
 const start=await phaseMilestone(db,s,'DAY1_START'),end=await phaseMilestone(db,s,'DAY1_END');
 const window=researchAnnouncementWindow(start,end,now.toISOString());
 const data=await researchPartialProjection(db,s);
 return recordPhaseAnnouncement(db,p,s,'RESEARCH_PARTIAL',expectedRevision,data.projection,data.source,window,authority,now,audit);
}
export async function readPhaseProjection(db:Database,phaseId:string){
 const r=(await db.query<{phase:Phase;projection_json:string;announced_at:string;appeal_until:string;revision:number}>(stmt('SELECT phase,projection_json,announced_at,appeal_until,revision FROM phase_announcement WHERE id=?',phaseId)))[0];
 return r?{phase:r.phase,projection:JSON.parse(r.projection_json) as unknown,announcedAt:r.announced_at,appealUntil:r.appeal_until,revision:r.revision}:null;
}
export function phaseAppealOpen(announcement:{announcedAt:string;appealUntil:string},now:string){return utcInstant(now)&&Date.parse(now)>=Date.parse(announcement.announcedAt)&&Date.parse(now)<=Date.parse(announcement.appealUntil)}

export function socialAnnouncementWindow(day2Start:string|null,day2End:string|null,announcedAt:string,configuredCountEnd:string|null=null){
 if(!utcInstant(day2Start)||!utcInstant(day2End)||!utcInstant(announcedAt))throw Error('EVENT_PHASE_UNSET');
 const start=Date.parse(day2Start),end=Date.parse(day2End),at=Date.parse(announcedAt),cutoff=configuredCountEnd===null?end:utcInstant(configuredCountEnd)?Date.parse(configuredCountEnd):NaN;
 if(!Number.isFinite(cutoff)||at<start||at>=Math.min(end,cutoff))throw Error('SOCIAL_PHASE_REVIEW_REQUIRED');
 return {announcedAt,appealUntil:new Date(at+3_600_000).toISOString()};
}
/** Receipt count, not grade, not competition completion, not number of file revisions.
 * A verified timely receipt is counted even when its accessible-content review is still pending or invalid.
 * Unverified time or missed cutoff stays internal and cannot leak any mark. */
export async function socialCountProjection(db:Database,s:PhaseScope){
 const teams=await db.query<{id:string;team_code:string;team_name:string}>(stmt("SELECT id,team_code,COALESCE(final_name,initial_name) team_name FROM team WHERE season_id=? AND category_id=? AND registration_status='ACCEPTED' ORDER BY team_code,id",s.seasonId,s.categoryId));
 const rows=await db.query<{team_id:string;kind:string;rev_id:string;source_at:string|null;source_provenance:string;deadline_status:string|null}>(stmt(`SELECT sub.team_id,sub.kind,r.id rev_id,r.source_at,r.time_provenance source_provenance,v.deadline_status FROM submission sub JOIN submission_rev r ON r.submission_id=sub.id AND r.season_id=sub.season_id LEFT JOIN submission_verification v ON v.submission_rev_id=r.id AND v.revision=(SELECT MAX(x.revision) FROM submission_verification x WHERE x.submission_rev_id=r.id)
 WHERE sub.season_id=? AND sub.kind IN('SOCIAL_C1','SOCIAL_C2','SOCIAL_C3','SOCIAL_C4') AND r.rule_version_id=?`,s.seasonId,s.ruleVersionId));
 const source=rows.filter(r=>r.source_at!==null&&r.source_provenance!=='UNVERIFIED'&&(r.deadline_status==='ON_TIME'||(['SOCIAL_C1','SOCIAL_C2'].includes(r.kind)&&['LATE_24H','RECOVERY_ZERO'].includes(r.deadline_status??''))));
 const projection=teams.map(t=>({teamCode:t.team_code,teamName:t.team_name,receivedCount:new Set(source.filter(r=>r.team_id===t.id).map(r=>r.kind)).size}));
 return {projection,source:source.map(r=>[r.team_id,r.kind,r.rev_id]).sort((a,b)=>a.join(':').localeCompare(b.join(':'))),unverified:rows.filter(r=>r.source_provenance==='UNVERIFIED'||r.deadline_status==='REVIEW_REQUIRED'||r.deadline_status===null).length};
}
export async function stageSocialCount(db:Database,p:Principal,s:PhaseScope,expectedRevision:number,authority:'LOCAL'|'CLOUD',now=new Date()){
 const audit=(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',s.seasonId)))[0]!.n;
 const start=await phaseMilestone(db,s,'DAY2_START'),end=await phaseMilestone(db,s,'DAY2_END'),configured=await phaseMilestone(db,s,'DAY2_COUNT_WINDOW_END');
 const w=socialAnnouncementWindow(start,end,now.toISOString(),configured),prior=(await db.query<{appeal_until:string}>(stmt("SELECT appeal_until FROM phase_announcement WHERE season_id=? AND category_id=? AND phase='SOCIAL_COUNT' ORDER BY revision DESC LIMIT 1",s.seasonId,s.categoryId)))[0],window={...w,appealUntil:prior?.appeal_until??w.appealUntil};
 const data=await socialCountProjection(db,s);return recordPhaseAnnouncement(db,p,s,'SOCIAL_COUNT',expectedRevision,data.projection,data.source,window,authority,now,audit);
}
