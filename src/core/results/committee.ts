import {stmt,type Database} from '../db/port.ts';
import type {PhaseScope} from '../evaluation/phases.ts';
import {tracks,allocateCategory,type Rankings,type Track,type CommitteeAllocation} from './awards.ts';
import type {RobotCategory} from '../robotics/animals.ts';
export type Kind='TIES'|'ALLOCATION';
export type TieGroup={key:string;track:Exclude<Track,'ROBOTICS'>;first:number;teamIds:string[]};
export type TieOrder={key:string;teamIds:string[]};
export type AllocationChoice={shortageAccepted:boolean;awardShortagesAccepted:Track[];excellenceTeamId:string|null;extraTeamIds:string[]};
export function committeeGroups(rankings:Rankings){
 const groups:TieGroup[]=[];
 for(const track of ['OVERALL','RESEARCH','SOCIAL'] as const){
  const starts=[...new Set(rankings[track].filter(r=>r.reason==='COMMITTEE_TIE_REQUIRED'&&r.tieStart!==undefined).map(r=>r.tieStart!))].sort((a,b)=>a-b);
  for(const first of starts){const teamIds=rankings[track].filter(r=>r.reason==='COMMITTEE_TIE_REQUIRED'&&r.tieStart===first&&r.rank===null).map(r=>r.teamId).sort();if(teamIds.length>1)groups.push({key:track+':'+first,track,first,teamIds})}
 }
 return groups;
}
/** An explicit committee ordering resolves only the exact still-tied groups. No score, eligibility, or robotics tie-break changes. */
export function applyCommitteeOrders(rankings:Rankings,groups:TieGroup[],orders:unknown):Rankings{
 if(!Array.isArray(orders)||orders.length!==groups.length||!groups.length)throw Error('TIE_GROUPS_REQUIRED');
 const result=Object.fromEntries(tracks.map(track=>[track,rankings[track].map(r=>({...r}))])) as Rankings;
 for(const g of groups){const order=orders.find(o=>o&&o.key===g.key) as TieOrder|undefined;
  if(!order||Object.keys(order).length!==2||!Array.isArray(order.teamIds)||order.teamIds.length!==g.teamIds.length||new Set(order.teamIds).size!==g.teamIds.length||order.teamIds.some(id=>!g.teamIds.includes(id)))throw Error('TIE_GROUP_SCOPE');
  const rows=result[g.track],members=order.teamIds.map((id,i)=>({...rows.find(r=>r.teamId===id)!,rank:g.first+i,unresolved:false,reason:null}));
  const first=rows.findIndex(r=>g.teamIds.includes(r.teamId));if(first<0||rows.slice(first,first+g.teamIds.length).some(r=>!g.teamIds.includes(r.teamId)))throw Error('TIE_GROUP_ORDER');rows.splice(first,g.teamIds.length,...members);
 }
 return result;
}
export function committeeAllocationChoice(category:RobotCategory,rankings:Rankings,eligible:string[],payload:unknown,decisionId:string){
 if(!payload||typeof payload!=='object'||Array.isArray(payload))throw Error('INVALID_COMMITTEE_ALLOCATION');
 const b=payload as AllocationChoice;
 if(Object.keys(b).length!==4||typeof b.shortageAccepted!=='boolean'||!Array.isArray(b.awardShortagesAccepted)||new Set(b.awardShortagesAccepted).size!==b.awardShortagesAccepted.length||b.awardShortagesAccepted.some(t=>!tracks.includes(t))||!(b.excellenceTeamId===null||typeof b.excellenceTeamId==='string')||!Array.isArray(b.extraTeamIds)||b.extraTeamIds.some(x=>typeof x!=='string')||new Set([...b.extraTeamIds,...(b.excellenceTeamId?[b.excellenceTeamId]:[])]).size!==b.extraTeamIds.length+(b.excellenceTeamId?1:0))throw Error('INVALID_COMMITTEE_ALLOCATION');
 const before=allocateCategory(category,rankings,eligible),shortage=before.review.includes('CAMP_SHORTAGE');
 if(b.shortageAccepted&&!shortage||!b.shortageAccepted&&!b.awardShortagesAccepted.length&&!b.excellenceTeamId&&!b.extraTeamIds.length)throw Error('NO_COMMITTEE_DECISION');
 const decision:CommitteeAllocation={shortageAccepted:b.shortageAccepted,awardShortagesAccepted:b.awardShortagesAccepted,...(b.excellenceTeamId?{excellenceTeamId:b.excellenceTeamId}:{}),extraTeamIds:b.extraTeamIds,decisionRef:decisionId,reasonCode:'COMMITTEE_RECORDED'};
 const result=allocateCategory(category,rankings,eligible,decision);
 return {decision,result};
}
export async function approvedCommittee(db:Database,s:PhaseScope,kind:Kind,basis:string){
 const row=(await db.query<{id:string;payload_json:string;decision_ref:string}>(stmt(`SELECT p.id,p.payload_json,p.decision_ref FROM product_committee_approval a JOIN product_committee_proposal p ON p.id=a.proposal_id AND p.season_id=a.season_id AND p.category_id=a.category_id AND p.rule_version_id=a.rule_version_id AND p.kind=a.kind AND p.basis=a.basis WHERE a.season_id=? AND a.category_id=? AND a.rule_version_id=? AND a.kind=? AND a.basis=?`,s.seasonId,s.categoryId,s.ruleVersionId,kind,basis)))[0];
 return row?{id:row.id,payload:JSON.parse(row.payload_json) as unknown,reference:row.decision_ref}:null;
}
