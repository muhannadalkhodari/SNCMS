import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';
import {phaseMilestone,researchAnnouncementWindow,socialAnnouncementWindow,researchPartialProjection,socialCountProjection,stageResearchPartial,stageSocialCount,type PhaseScope,type Phase} from '../evaluation/phases.ts';
type A='LOCAL'|'CLOUD';
async function scope(db:Database,code:string,authority?:A):Promise<PhaseScope>{
 if(!['SCHOOL','UNI'].includes(code))throw Error('NOT_FOUND');const s=await activeSeason(db);
 const c=(await db.query<{category_id:string;rule_version_id:string}>(stmt('SELECT c.id category_id,r.rule_version_id FROM category c JOIN season_current_rule r ON r.season_id=c.season_id WHERE c.season_id=? AND c.code=?',s.id,code)))[0];
 if(!c||!s.epoch_id||authority&&s.authority!==authority)throw Error('NOT_FOUND');return {seasonId:s.id,categoryId:c.category_id,ruleVersionId:c.rule_version_id,epochId:s.epoch_id};
}
function phase(k:string):Phase{if(k==='research')return 'RESEARCH_PARTIAL';if(k==='social')return 'SOCIAL_COUNT';throw Error('NOT_FOUND')}
async function latest(db:Database,s:PhaseScope,k:Phase){
 return (await db.query<{id:string;revision:number;announced_at:string;appeal_until:string;projection_json:string}>(stmt('SELECT id,revision,announced_at,appeal_until,projection_json FROM phase_announcement WHERE season_id=? AND category_id=? AND rule_version_id=? AND phase=? ORDER BY revision DESC LIMIT 1',s.seasonId,s.categoryId,s.ruleVersionId,k)))[0]??null;
}
type PublicTeam={teamCode:string;teamName:string;report?:string|null;presentation?:string|null;receivedCount?:number};
function project(k:Phase,v:unknown):PublicTeam[]{
 if(!Array.isArray(v))throw Error('INVALID_PHASE_PROJECTION');
 const mark=(x:unknown,max:number)=>{if(x===null)return null;if(typeof x!=='string'||!/^\d+(?:\.\d+)?$/.test(x)||!Number.isFinite(Number(x))||Number(x)<0||Number(x)>max)throw Error('INVALID_PHASE_PROJECTION');return x};
 return v.map(r=>{if(!r||typeof r.teamCode!=='string'||typeof r.teamName!=='string'||r.teamCode.length>80||r.teamName.length>200)throw Error('INVALID_PHASE_PROJECTION');
  if(k==='RESEARCH_PARTIAL')return {teamCode:r.teamCode,teamName:r.teamName,report:mark(r.report,35),presentation:mark(r.presentation,15)};
  if(!Number.isInteger(r.receivedCount)||r.receivedCount<0||r.receivedCount>4)throw Error('INVALID_PHASE_PROJECTION');
  return {teamCode:r.teamCode,teamName:r.teamName,receivedCount:r.receivedCount};
 });
}
export async function phaseDesk(db:Database,p:Principal,code:string,kind:string,authority:A,now=new Date()){
 const s=await scope(db,code,authority),k=phase(kind);if(!await permits(db,p,'publication.approve',s,now))throw Error('NOT_FOUND');
 const head=await latest(db,s,k),data=k==='RESEARCH_PARTIAL'?await researchPartialProjection(db,s):await socialCountProjection(db,s);
 let eligible=false,appealUntil:string|null=null;try{
  const w=k==='RESEARCH_PARTIAL'?researchAnnouncementWindow(await phaseMilestone(db,s,'DAY1_START'),await phaseMilestone(db,s,'DAY1_END'),now.toISOString()):socialAnnouncementWindow(await phaseMilestone(db,s,'DAY2_START'),await phaseMilestone(db,s,'DAY2_END'),now.toISOString(),await phaseMilestone(db,s,'DAY2_COUNT_WINDOW_END'));
  eligible=k==='SOCIAL_COUNT'||!head||head.appeal_until===w.appealUntil;appealUntil=head?.appeal_until??w.appealUntil;
 }catch{/* dates not configured or out of approved window */}
 return {phase:k,eligible,appealUntil,head:head?{revision:head.revision,announcedAt:head.announced_at,appealUntil:head.appeal_until}:null,projection:project(k,data.projection),unverified:'unverified' in data?data.unverified:0};
}
export async function publishPhase(db:Database,p:Principal,code:string,kind:string,revision:number,authority:A,now=new Date()){
 const s=await scope(db,code,authority),k=phase(kind);if(!await permits(db,p,'publication.approve',s,now)||!Number.isSafeInteger(revision)||revision<0)throw Error('NOT_FOUND');
 return k==='RESEARCH_PARTIAL'?stageResearchPartial(db,p,s,revision,authority,now):stageSocialCount(db,p,s,revision,authority,now);
}
export async function publicPhase(db:Database,code:string,kind:string){
 const s=await scope(db,code),k=phase(kind),r=await latest(db,s,k);if(!r)return null;
 return {phase:k,revision:r.revision,announcedAt:r.announced_at,appealUntil:r.appeal_until,projection:project(k,JSON.parse(r.projection_json)),syntheticOnly:true};
}
