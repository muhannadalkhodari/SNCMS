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
 const marks=await db.query<{team_id:string;component:'REPORT'|'PRESENTATION';id:string;score_n:string;score_d:string}>(stmt(`SELECT e.team_id,e.component,e.id,e.score_n,e.score_d FROM evaluation_approval e WHERE e.season_id=? AND e.category_id=? AND e.department='RESEARCH' AND e.component IN('REPORT','PRESENTATION') AND e.rule_version_id=? AND revision=(SELECT MAX(x.revision) FROM evaluation_approval x WHERE x.team_id=e.team_id AND x.department=e.department AND x.component=e.component AND x.rule_version_id=e.rule_version_id)`,s.seasonId,s.categoryId,s.ruleVersionId));
 const projection=teams.map(t=>{
  const mark=(component:'REPORT'|'PRESENTATION')=>{const m=marks.find(x=>x.team_id===t.id&&x.component===component);return m?display(fromExact({numerator:m.score_n,denominator:m.score_d})):null};
  // Null denotes unresolved/missing, never a zero; only allowed competition labels and marks.
  return {teamCode:t.team_code,teamName:t.team_name,report:mark('REPORT'),presentation:mark('PRESENTATION')};
 });
 return {projection,source:marks.map(m=>[m.team_id,m.component,m.id,m.score_n,m.score_d]).sort((a,b)=>a.join(':').localeCompare(b.join(':')))};
}
export async function recordPhaseAnnouncement(db:Database,p:Principal,s:PhaseScope,phase:Phase,expectedRevision:number,projection:unknown,source:unknown,window:{announcedAt:string;appealUntil:string},authority:'LOCAL'|'CLOUD',now=new Date()){
 if(!await permits(db,p,'publication.approve',{seasonId:s.seasonId,categoryId:s.categoryId},now))throw Error('NOT_FOUND');
 const prior=(await db.query<{revision:number;appeal_until:string;announced_at:string}>(stmt('SELECT revision,appeal_until,announced_at FROM phase_announcement WHERE season_id=? AND category_id=? AND phase=? ORDER BY revision DESC LIMIT 1',s.seasonId,s.categoryId,phase)))[0];
 if((prior?.revision??0)!==expectedRevision)throw Error('PHASE_STALE');
 // A revised snapshot never silently extends the original appeal window.
 if(prior&&prior.appeal_until!==window.appealUntil)throw Error('APPEAL_WINDOW_CHANGE_REVIEW');
 const id=crypto.randomUUID(),g=crypto.randomUUID(),at=now.toISOString(),rev=expectedRevision+1,digest=await sha256(JSON.stringify([phase,s,projection,source,window]));
 await db.batch([stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM category c JOIN season_current_rule cr ON cr.season_id=c.season_id JOIN authority_epoch e ON e.season_id=c.season_id JOIN role_assignment r ON r.season_id=c.season_id AND r.user_id=? JOIN session ss ON ss.id=? AND ss.user_id=r.user_id JOIN user_account u ON u.id=r.user_id
 WHERE c.id=? AND c.season_id=? AND cr.rule_version_id=? AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND r.role_code='SEASON_ADMIN' AND (r.category_id IS NULL OR r.category_id=c.id) AND r.task_id IS NULL AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE'
 AND COALESCE((SELECT MAX(revision) FROM phase_announcement WHERE season_id=c.season_id AND category_id=c.id AND phase=?),0)=?) THEN 1 ELSE 0 END`,g,p.userId,p.sessionId,s.categoryId,s.seasonId,s.ruleVersionId,s.epochId,authority,at,at,phase,expectedRevision),
 stmt('INSERT INTO phase_announcement(id,season_id,category_id,rule_version_id,phase,revision,input_digest,projection_json,announced_at,appeal_until,epoch_id,approver_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',id,s.seasonId,s.categoryId,s.ruleVersionId,phase,rev,digest,JSON.stringify(projection),window.announcedAt,window.appealUntil,s.epochId,p.userId,at),
 await auditInsert({seasonId:s.seasonId,epochId:s.epochId,actorId:p.userId,action:'PHASE_ANNOUNCEMENT',targetKind:'CATEGORY',targetId:s.categoryId,priorRevision:expectedRevision,newRevision:rev,reasonCode:phase,at}),stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,revision:rev,digest,phase,...window};
}
/** Internal synthetic release record; never transmits to the actual public site. */
export async function stageResearchPartial(db:Database,p:Principal,s:PhaseScope,expectedRevision:number,authority:'LOCAL'|'CLOUD',now=new Date()){
 const start=await phaseMilestone(db,s,'DAY1_START'),end=await phaseMilestone(db,s,'DAY1_END');
 const window=researchAnnouncementWindow(start,end,now.toISOString());
 const data=await researchPartialProjection(db,s);
 return recordPhaseAnnouncement(db,p,s,'RESEARCH_PARTIAL',expectedRevision,data.projection,data.source,window,authority,now);
}
export async function readPhaseProjection(db:Database,phaseId:string){
 const r=(await db.query<{phase:Phase;projection_json:string;announced_at:string;appeal_until:string;revision:number}>(stmt('SELECT phase,projection_json,announced_at,appeal_until,revision FROM phase_announcement WHERE id=?',phaseId)))[0];
 return r?{phase:r.phase,projection:JSON.parse(r.projection_json) as unknown,announcedAt:r.announced_at,appealUntil:r.appeal_until,revision:r.revision}:null;
}
export function phaseAppealOpen(announcement:{announcedAt:string;appealUntil:string},now:string){return utcInstant(now)&&Date.parse(now)>=Date.parse(announcement.announcedAt)&&Date.parse(now)<=Date.parse(announcement.appealUntil)}
