import {stmt,type Database} from '../db/port.ts';import type {Principal} from '../auth/service.ts';import {permits} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';import {decryptPayload,type ImportKeys} from '../registration/crypto.ts';
import {phaseAppealOpen} from '../evaluation/phases.ts';import {receiveAppeal,decideAppeal} from '../evaluation/appeals.ts';import {evidenceScope,assertEvidence} from './evidence.ts';
type A='LOCAL'|'CLOUD';
const kinds=['ROUND_SCORE','RESEARCH_REPORT','RESEARCH_PRESENTATION','SOCIAL_OMISSION'] as const;
type Kind=typeof kinds[number];
async function access(db:Database,p:Principal){
 const s=await activeSeason(db),cats=await db.query<{id:string}>(stmt('SELECT id FROM category WHERE season_id=?',s.id)),allowed=[];
 for(const c of cats){const scope={seasonId:s.id,categoryId:c.id};const write=await permits(db,p,'appeal.write',scope),review=await permits(db,p,'appeal.review',scope),read=await permits(db,p,'appeal.read',scope);if(write||review||read)allowed.push({id:c.id,write,review})}
 if(!allowed.length)throw Error('NOT_FOUND');return {s,allowed};
}
export async function appealDesk(db:Database,p:Principal){
 const {s,allowed}=await access(db,p),ids=allowed.map(x=>x.id),ph=ids.map(()=>'?').join(',');
 const teams=await db.query<{id:string;category_id:string;code:string;name:string}>(stmt(`SELECT id,category_id,team_code code,coalesce(final_name,initial_name) name FROM team WHERE season_id=? AND category_id IN(${ph}) AND roster_status='LOCKED' ORDER BY team_code LIMIT 500`,s.id,...ids));
 const appeals=await db.query<{id:string;team_id:string;category_id:string;kind:string;reason_code:string;received_at:string;evidence_ref:string;decision:string|null;decision_ref:string|null}>(stmt(`SELECT a.id,a.team_id,a.category_id,a.kind,a.reason_code,a.received_at,a.evidence_ref,d.decision,d.decision_ref FROM appeal a LEFT JOIN appeal_decision d ON d.appeal_id=a.id WHERE a.season_id=? AND a.category_id IN(${ph}) ORDER BY a.received_at DESC LIMIT 500`,s.id,...ids));
 return {teams:teams.map(t=>({id:t.id,code:t.code,name:t.name,write:allowed.find(c=>c.id===t.category_id)!.write})),appeals:appeals.map(a=>({...a,team:teams.find(t=>t.id===a.team_id)?.name??'فريق',review:allowed.find(c=>c.id===a.category_id)!.review}))};
}
export async function appealChoices(db:Database,p:Principal,keys:ImportKeys,teamId:string,now=new Date()){
 const {season,scope}=await evidenceScope(db,teamId);if(!await permits(db,p,'appeal.write',scope))throw Error('NOT_FOUND');
 const roster=await db.query<{id:string;review_id:string;encrypted_member:string}>(stmt("SELECT m.id,m.review_id,m.encrypted_member FROM roster_member m JOIN roster_review r ON r.id=m.review_id JOIN team t ON t.id=m.team_id WHERE m.team_id=? AND m.season_id=? AND t.roster_status='LOCKED' AND r.decision='LOCKED' AND r.revision=(SELECT MAX(x.revision) FROM roster_review x WHERE x.submission_id=r.submission_id) ORDER BY m.ordinal",teamId,season.id));
 const members=await Promise.all(roster.map(async m=>{const payload=await decryptPayload(keys,[season.id,teamId,m.review_id,m.id].join(':'),m.encrypted_member) as {name:string};return {id:m.id,name:payload.name}}));
 const sources: {id:string;kind:Kind;label:string;until:string}[]=[];
 const round=await db.query<{id:string;ordinal:number;announced_at:string;appeal_until:string}>(stmt(`SELECT n.id,r.ordinal,n.announced_at,n.appeal_until FROM round_announcement n JOIN round_attempt a ON a.id=n.attempt_id JOIN round r ON r.id=a.round_id JOIN round_slot sl ON sl.round_id=r.id WHERE a.season_id=? AND a.category_id=? AND sl.team_id=? AND n.revision=(SELECT MAX(x.revision) FROM round_announcement x WHERE x.attempt_id=a.id) ORDER BY n.announced_at DESC`,season.id,scope.categoryId,teamId));
 for(const x of round)if(phaseAppealOpen({announcedAt:x.announced_at,appealUntil:x.appeal_until},now.toISOString()))sources.push({id:x.id,kind:'ROUND_SCORE',label:'نتيجة المباراة '+x.ordinal,until:x.appeal_until});
 const phases=await db.query<{id:string;phase:string;announced_at:string;appeal_until:string;projection_json:string}>(stmt('SELECT a.id,a.phase,a.announced_at,a.appeal_until,a.projection_json FROM phase_announcement a WHERE a.season_id=? AND a.category_id=? AND a.revision=(SELECT MAX(x.revision) FROM phase_announcement x WHERE x.season_id=a.season_id AND x.category_id=a.category_id AND x.phase=a.phase)',season.id,scope.categoryId));
 const code=(await db.query<{team_code:string}>(stmt('SELECT team_code FROM team WHERE id=?',teamId)))[0]!.team_code;
 for(const x of phases)if(phaseAppealOpen({announcedAt:x.announced_at,appealUntil:x.appeal_until},now.toISOString())&&(JSON.parse(x.projection_json) as {teamCode:string}[]).some(y=>y.teamCode===code)){if(x.phase==='RESEARCH_PARTIAL')sources.push({id:x.id,kind:'RESEARCH_REPORT',label:'درجة التقرير البحثي',until:x.appeal_until},{id:x.id,kind:'RESEARCH_PRESENTATION',label:'درجة العرض التقديمي',until:x.appeal_until});if(x.phase==='SOCIAL_COUNT')sources.push({id:x.id,kind:'SOCIAL_OMISSION',label:'عدد تسليمات التواصل',until:x.appeal_until})}
 return {members,sources};
}
export async function receiveProductAppeal(db:Database,p:Principal,keys:ImportKeys,teamId:string,b:Record<string,unknown>,authority:A){
 const {season,scope}=await evidenceScope(db,teamId);if(season.authority!==authority||!await permits(db,p,'appeal.write',scope)||!kinds.includes(b.kind as Kind)||typeof b.sourceId!=='string'||typeof b.representativeId!=='string'||typeof b.fileId!=='string')throw Error('NOT_FOUND');
 const choices=await appealChoices(db,p,keys,teamId);if(!choices.sources.some(x=>x.id===b.sourceId&&x.kind===b.kind)||!choices.members.some(x=>x.id===b.representativeId))throw Error('APPEAL_WINDOW_CLOSED');
 await assertEvidence(db,teamId,'APPEAL',b.fileId);
 return receiveAppeal(db,p,{teamId,kind:b.kind as Kind,sourceId:b.sourceId,representativeId:b.representativeId,reasonCode:'EVIDENCE_SUBMITTED',evidenceRef:b.fileId},authority);
}
async function correctionChoices(db:Database,id:string){
 const a=(await db.query<{id:string;kind:Kind;team_id:string;category_id:string;season_id:string;received_at:string;round_announcement_id:string|null;phase_announcement_id:string|null}>(stmt('SELECT id,kind,team_id,category_id,season_id,received_at,round_announcement_id,phase_announcement_id FROM appeal WHERE id=?',id)))[0];if(!a)throw Error('NOT_FOUND');
 let correction:string|null=null;
 if(a.kind==='ROUND_SCORE')correction=(await db.query<{id:string}>(stmt("SELECT q.id FROM round_correction_request q JOIN round_announcement n ON n.attempt_id=q.attempt_id WHERE n.id=? AND q.state='OPEN'",a.round_announcement_id)))[0]?.id??null;
 else if(a.kind==='SOCIAL_OMISSION')correction=(await db.query<{id:string}>(stmt(`SELECT v.id FROM submission_verification v JOIN submission_rev r ON r.id=v.submission_rev_id JOIN submission sub ON sub.id=r.submission_id WHERE sub.team_id=? AND sub.season_id=? AND sub.kind IN('SOCIAL_C1','SOCIAL_C2','SOCIAL_C3','SOCIAL_C4') AND v.checked_at>=? AND r.source_at IS NOT NULL AND r.time_provenance<>'UNVERIFIED' AND (v.deadline_status='ON_TIME' OR (sub.kind IN('SOCIAL_C1','SOCIAL_C2') AND v.deadline_status IN('LATE_24H','RECOVERY_ZERO'))) AND v.revision=(SELECT MAX(x.revision) FROM submission_verification x WHERE x.submission_rev_id=r.id) ORDER BY v.checked_at DESC LIMIT 1`,a.team_id,a.season_id,a.received_at)))[0]?.id??null;
 else{const component=a.kind==='RESEARCH_REPORT'?'REPORT':'PRESENTATION';correction=(await db.query<{id:string}>(stmt("SELECT e.id FROM evaluation_approval e JOIN season_current_rule r ON r.season_id=e.season_id AND r.rule_version_id=e.rule_version_id WHERE e.team_id=? AND e.season_id=? AND e.department='RESEARCH' AND e.component=? ORDER BY e.revision DESC LIMIT 1",a.team_id,a.season_id,component)))[0]?.id??null}
 return {a,correction};
}
export async function appealReviewInfo(db:Database,p:Principal,id:string){const {a,correction}=await correctionChoices(db,id),s=await activeSeason(db);if(a.season_id!==s.id||!await permits(db,p,'appeal.review',{seasonId:a.season_id,categoryId:a.category_id}))throw Error('NOT_FOUND');return {kind:a.kind,teamId:a.team_id,canAccept:!!correction}}
export async function decideProductAppeal(db:Database,p:Principal,id:string,b:Record<string,unknown>,authority:A){
 const {a,correction}=await correctionChoices(db,id),s=await activeSeason(db);if(a.season_id!==s.id||s.authority!==authority||!await permits(db,p,'appeal.review',{seasonId:a.season_id,categoryId:a.category_id})||!['ACCEPTED','REJECTED'].includes(String(b.decision))||typeof b.fileId!=='string')throw Error('NOT_FOUND');
 await assertEvidence(db,a.team_id,'APPEAL_DECISION',b.fileId);if(b.decision==='ACCEPTED'&&!correction)throw Error('CORRECTION_REQUIRED');
 return decideAppeal(db,p,id,{decision:b.decision as 'ACCEPTED'|'REJECTED',reasonCode:'HUMAN_EVIDENCE_REVIEW',decisionRef:b.fileId,...(b.decision==='ACCEPTED'&&correction?{correctionRef:correction}:{})},authority);
}
