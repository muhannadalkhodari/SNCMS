import type {RobotCategory} from '../robotics/animals.ts';
import {rankRobotics} from '../robotics/ranking.ts';
import {rankSocial,type LateDaysPolicy} from '../evaluation/social-result.ts';
import {rankOverall,rankResearch,type OverallInput} from './overall.ts';
export const tracks=['OVERALL','ROBOTICS','RESEARCH','SOCIAL'] as const;
export type Track=typeof tracks[number];
export type RankEntry={teamId:string;rank:number|null;tieStart?:number;eligible:boolean;unresolved:boolean;reason:string|null};
export type Rankings=Record<Track,RankEntry[]>;
export type Award={track:Track;place:number;teamId:string};
export type Seat={teamId:string;basis:Track|'EXCELLENCE'|'COMMITTEE_EXTRA';decisionRef?:string};
export interface CommitteeAllocation{shortageAccepted?:boolean;awardShortagesAccepted?:Track[];excellenceTeamId?:string;extraTeamIds?:string[];decisionRef:string;reasonCode:string}
export function buildRankings(category:RobotCategory,teams:readonly OverallInput[],policy:LateDaysPolicy|null):Rankings{
 const eligible=teams.filter(t=>t.conduct==='ELIGIBLE'),excluded=teams.filter(t=>t.conduct!=='ELIGIBLE').map(t=>({teamId:t.teamId,rank:null,eligible:false,unresolved:t.conduct==='REVIEW_REQUIRED',reason:t.conduct==='REVIEW_REQUIRED'?'CONDUCT_REVIEW_REQUIRED':'COMMITTEE_DISQUALIFIED'}));
 const rows:Rankings={
 OVERALL:rankOverall(category,eligible,policy).map(t=>({teamId:t.teamId,rank:t.rank,...(t.tieStart!==undefined?{tieStart:t.tieStart}:{}),eligible:t.complete,unresolved:t.status==='REVIEW_REQUIRED',reason:t.reason})),
 ROBOTICS:rankRobotics(category,eligible.map(t=>t.robotics)).map(t=>({teamId:t.teamId,rank:t.rank,eligible:t.complete,unresolved:t.status==='REVIEW_REQUIRED',reason:t.reason})),
 RESEARCH:rankResearch(eligible.map(t=>t.research)).map(t=>({teamId:t.teamId,rank:t.rank,...(t.tieStart!==undefined?{tieStart:t.tieStart}:{}),eligible:t.complete,unresolved:t.rank===null&&t.reason!=='COMPLETION_REQUIRED',reason:t.reason})),
 SOCIAL:rankSocial(eligible.map(t=>t.social),policy).map(t=>({teamId:t.teamId,rank:t.rank,...(t.tieStart!==undefined?{tieStart:t.tieStart}:{}),eligible:t.complete,unresolved:t.rank===null,reason:t.reason}))
 };
 for(const track of tracks)rows[track].push(...excluded);return rows;
}
function validate(rankings:Rankings){for(const track of tracks){const r=rankings[track];if(new Set(r.map(x=>x.teamId)).size!==r.length||new Set(r.filter(x=>x.rank!==null).map(x=>x.rank)).size!==r.filter(x=>x.rank!==null).length)throw Error('RANKING_INVALID');}}
/** Do not skip over an unresolved potentially eligible rank. Known ineligible entries are not selected. */
function select(rows:readonly RankEntry[],used:Set<string>,limit:number,eligibleOnly?:Set<string>){
 const picks:string[]=[];let blocked=false;
 for(const r of rows){if(picks.length===limit)break;if(used.has(r.teamId)||eligibleOnly&&!eligibleOnly.has(r.teamId))continue;
  if(r.unresolved){blocked=true;break;}if(r.rank!==null&&r.eligible)picks.push(r.teamId);
 }
 return {picks,blocked};
}
export function allocateCategory(category:RobotCategory,rankings:Rankings,completeTeams:readonly string[],committee:CommitteeAllocation|null=null){
 validate(rankings);const teamSet=new Set(rankings.OVERALL.map(r=>r.teamId)),complete=new Set(completeTeams);if(complete.size!==completeTeams.length||[...complete].some(id=>!teamSet.has(id)))throw Error('TEAM_SCOPE');
 const awards:Award[]=[],seats:Seat[]=[],review:string[]=[],used=new Set<string>();
 for(const track of tracks){if(rankings[track].some(x=>x.unresolved))review.push(track+'_UNRESOLVED_RANK');const r=select(rankings[track],new Set(),3);r.picks.forEach((teamId,i)=>awards.push({track,place:i+1,teamId}));if(r.blocked)review.push(track+'_AWARD_TIE');else if(r.picks.length<3)review.push(track+'_AWARD_SHORTAGE');}
 let blocked=false;
 for(const [track,limit] of [['OVERALL',3],['ROBOTICS',1],['RESEARCH',1],['SOCIAL',1]] as const){
  if(blocked)break;const r=select(rankings[track],used,limit,complete);
  for(const teamId of r.picks){seats.push({teamId,basis:track});used.add(teamId);}
  if(r.blocked){review.push(track+'_CAMP_TIE');blocked=true;}
 }
 if(seats.length<6&&!blocked)review.push('CAMP_SHORTAGE');
 if(committee){
  if(!/^[A-Za-z0-9_-]{3,100}$/.test(committee.decisionRef)||!/^[A-Z][A-Z0-9_]{2,63}$/.test(committee.reasonCode))throw Error('COMMITTEE_DECISION_REQUIRED');
  if(blocked&&(committee.excellenceTeamId||committee.extraTeamIds?.length))throw Error('CAMP_TIE_UNRESOLVED');
  const eligible=new Set(completeTeams);
  const add=(teamId:string,basis:Seat['basis'])=>{if(!teamSet.has(teamId)||used.has(teamId)||!eligible.has(teamId))throw Error('CAMP_ELIGIBILITY');used.add(teamId);seats.push({teamId,basis,decisionRef:committee.decisionRef});};
  if(committee.excellenceTeamId){if(seats.length<6)throw Error('EXCELLENCE_NOT_BASE_SEAT');add(committee.excellenceTeamId,'EXCELLENCE');}
  for(const id of committee.extraTeamIds??[])add(id,'COMMITTEE_EXTRA');
  if(committee.shortageAccepted&&review.includes('CAMP_SHORTAGE'))review.splice(review.indexOf('CAMP_SHORTAGE'),1);
  for(const track of committee.awardShortagesAccepted??[]){if(!tracks.includes(track)||!review.includes(track+'_AWARD_SHORTAGE'))throw Error('AWARD_SHORTAGE_NOT_PRESENT');review.splice(review.indexOf(track+'_AWARD_SHORTAGE'),1);}
 }
 return {category,awards,seats,status:review.length?'REVIEW_REQUIRED' as const:'READY' as const,review,committee:committee?{reasonCode:committee.reasonCode,decisionRef:committee.decisionRef}:null};
}
export function computeCategory(category:RobotCategory,teams:readonly OverallInput[],policy:LateDaysPolicy|null,committee:CommitteeAllocation|null=null){
 const rankings=buildRankings(category,teams,policy),complete=rankings.OVERALL.filter(t=>t.eligible&&!t.unresolved&&t.rank!==null).map(t=>t.teamId);
 // A tied complete team must remain visible to the allocation gate, not disappear.
 const candidates=rankings.OVERALL.filter(t=>t.eligible&&t.reason!=='COMMITTEE_DISQUALIFIED').map(t=>t.teamId);
 return {rankings,completeTeams:complete,allocation:allocateCategory(category,rankings,candidates,committee)};
}
