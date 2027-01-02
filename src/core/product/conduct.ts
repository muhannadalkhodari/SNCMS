import {stmt,type Database} from '../db/port.ts';import type {Principal} from '../auth/service.ts';import {activeSeason} from '../season/active.ts';import {permits} from '../access/policy.ts';import {recordConduct,readConduct,conductEligibility} from '../evaluation/conduct.ts';import {evidenceScope,assertEvidence} from './evidence.ts';import {localToUtc} from '../operations/deadlines.ts';
type A='LOCAL'|'CLOUD';
export async function conductDesk(db:Database,p:Principal){
 const s=await activeSeason(db),cats=await db.query<{id:string}>(stmt('SELECT id FROM category WHERE season_id=?',s.id)),allowed:{id:string;write:boolean;review:boolean}[]=[];
 for(const c of cats){const sc={seasonId:s.id,categoryId:c.id},write=await permits(db,p,'appeal.write',sc),review=await permits(db,p,'appeal.review',sc),read=await permits(db,p,'appeal.read',sc);if(write||review||read)allowed.push({id:c.id,write,review})}
 if(!allowed.length)throw Error('NOT_FOUND');const ids=allowed.map(c=>c.id);
 const teams=await db.query<{id:string;category_id:string;code:string;name:string}>(stmt(`SELECT id,category_id,team_code code,coalesce(final_name,initial_name) name FROM team WHERE season_id=? AND category_id IN(${ids.map(()=>'?').join(',')}) ORDER BY team_code LIMIT 500`,s.id,...ids));
 return {teams:teams.map(t=>({id:t.id,code:t.code,name:t.name,write:allowed.find(x=>x.id===t.category_id)!.write,review:allowed.find(x=>x.id===t.category_id)!.review})),timezone:s.timezone};
}
export async function conductTeam(db:Database,p:Principal,id:string,authority:A){
 const {season,scope}=await evidenceScope(db,id);if(season.authority!==authority)throw Error('NOT_FOUND');
 const rows=await readConduct(db,p,id,authority),rule=(await db.query<{rule_version_id:string}>(stmt('SELECT rule_version_id FROM season_current_rule WHERE season_id=?',season.id)))[0];if(!rule)throw Error('NOT_FOUND');
 const eligibility=await conductEligibility(db,id,rule.rule_version_id),canWrite=await permits(db,p,'appeal.write',scope),canReview=await permits(db,p,'appeal.review',scope);
 return {eligibility,canWrite,canReview,events:rows.map(x=>({id:x.id,kind:x.kind,decision:x.decision,occurredAt:x.occurred_at,recordedAt:x.created_at,reason:x.reason_code,evidenceRef:x.evidence_ref,own:x.actor_id===p.userId,canDecide:canReview&&x.actor_id!==p.userId&&!rows.some(n=>n.prior_event_id===x.id)}))};
}
const decisions=['NO_ACTION','WARNING_CONFIRMED','DISQUALIFY','REVIEW_REQUIRED','REINSTATE'] as const;
export async function conductAction(db:Database,p:Principal,id:string,action:string,b:Record<string,unknown>,authority:A,now=new Date()){
 const {season,scope}=await evidenceScope(db,id);if(season.authority!==authority||typeof b.fileId!=='string')throw Error('NOT_FOUND');
 if(action==='record'){
  if(!await permits(db,p,'appeal.write',scope)||!['OBSERVATION','WARNING'].includes(String(b.kind))||typeof b.occurredAt!=='string')throw Error('NOT_FOUND');
  await assertEvidence(db,id,'APPEAL',b.fileId);
  const occurredAt=localToUtc(b.occurredAt.length===16?b.occurredAt+':00':b.occurredAt,season.timezone);
  return recordConduct(db,p,id,{kind:b.kind as 'OBSERVATION'|'WARNING',reasonCode:b.kind==='WARNING'?'RULE_WARNING':'EVENT_OBSERVATION',evidenceRef:b.fileId,occurredAt},authority,now)
 }
 if(action==='decide'){
  if(!await permits(db,p,'appeal.review',scope)||b.reviewed!==true||!decisions.includes(b.decision as typeof decisions[number])||typeof b.eventId!=='string')throw Error('NOT_FOUND');
  const view=await conductTeam(db,p,id,authority),prior=view.events.find(e=>e.id===b.eventId&&e.canDecide);if(!prior)throw Error('INDEPENDENT_COMMITTEE_REVIEW_REQUIRED');
  const kind=prior.kind==='OBSERVATION'||prior.kind==='WARNING'?'COMMITTEE_DECISION':'CORRECTION';if(b.decision==='REINSTATE'&&kind!=='CORRECTION')throw Error('CORRECTION_REQUIRED');
  await assertEvidence(db,id,'APPEAL_DECISION',b.fileId);
  return recordConduct(db,p,id,{kind,decision:b.decision as typeof decisions[number],priorEventId:prior.id,reasonCode:kind==='CORRECTION'?'COMMITTEE_CORRECTION':'COMMITTEE_REVIEW',evidenceRef:b.fileId,occurredAt:now.toISOString(),committeeReviewed:true},authority,now)
 }
 throw Error('INVALID_REQUEST');
}
