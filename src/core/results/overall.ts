import {compare,display,exact,frac,fromExact,over,plus,times,type Exact} from '../evaluation/exact.ts';
import {roboticsMetrics,type RankingInput,type RankingMetrics} from '../robotics/ranking.ts';
import type {RobotCategory} from '../robotics/animals.ts';
import {researchTotal} from '../evaluation/research.ts';
import {rankSocial,type SocialRankingInput,type LateDaysPolicy} from '../evaluation/social-result.ts';
export interface ResearchInput{teamId:string;report:Exact|null;presentation:Exact|null;discussion:Exact|null;reportOnTime:boolean;presentationOnTime:boolean;discussionAttended:boolean}
export interface OverallInput{teamId:string;robotics:RankingInput;research:ResearchInput;social:SocialRankingInput;conduct:'ELIGIBLE'|'DISQUALIFIED'|'REVIEW_REQUIRED'}
type Track='robotics'|'research'|'social';
function bound(x:Exact){const f=fromExact(x);if(compare(f,frac(0n))<0||compare(f,frac(100n))>0)throw Error('NORMALIZED_BOUND');return f}
export function weightedOverall(robotics:Exact,research:Exact,social:Exact){
 const marks=[robotics,research,social].map(bound),weights=[50n,30n,20n];return exact(marks.reduce((a,b,i)=>plus(a,times(b,frac(weights[i]!,100n))),frac(0n)));
}
export function researchMetrics(r:ResearchInput){
 const total=r.report&&r.presentation&&r.discussion?researchTotal(r.report,r.presentation,r.discussion):null;
 return {total,discussion:r.discussion,complete:!!total&&r.reportOnTime&&r.presentationOnTime&&r.discussionAttended};
}
export interface OverallMetric{teamId:string;robotics:Exact|null;research:Exact|null;social:Exact|null;total:Exact|null;display:string|null;complete:boolean;conduct:OverallInput['conduct'];roboticsMetrics:RankingMetrics;researchMetrics:ReturnType<typeof researchMetrics>;socialMetrics:ReturnType<typeof rankSocial>[number]}
export function overallMetrics(category:RobotCategory,team:OverallInput,latePolicy:LateDaysPolicy|null):OverallMetric{
 if([team.robotics.teamId,team.research.teamId,team.social.teamId].some(id=>id!==team.teamId))throw Error('TEAM_SCOPE');
 const r=roboticsMetrics(category,team.robotics),q=researchMetrics(team.research),s=rankSocial([team.social],latePolicy)[0]!;
 const normalized=r.normalized?exact(frac(BigInt(r.normalized.numerator),BigInt(r.normalized.denominator))):null;
 const total=normalized&&q.total&&s.total?weightedOverall(normalized,q.total,s.total):null;
 return {teamId:team.teamId,robotics:normalized,research:q.total,social:s.total,total,display:total?display(fromExact(total)):null,complete:r.complete&&q.complete&&s.complete,conduct:team.conduct,roboticsMetrics:r,researchMetrics:q,socialMetrics:s};
}
export interface RankedOverall extends OverallMetric{rank:number|null;tieStart?:number;status:'RANKED'|'REVIEW_REQUIRED'|'INCOMPLETE'|'DISQUALIFIED';reason:string|null}
const trackOrder:readonly Track[]=['robotics','research','social'];
export function compareOverall(a:OverallMetric,b:OverallMetric){
 if(!a.total||!b.total)throw Error('UNRESOLVED_TOTAL');
 let order=compare(fromExact(b.total),fromExact(a.total));for(const track of trackOrder){if(order)break;order=compare(fromExact(b[track]!),fromExact(a[track]!))}return order;
}
export function rankOverall(category:RobotCategory,teams:readonly OverallInput[],latePolicy:LateDaysPolicy|null){
 if(new Set(teams.map(x=>x.teamId)).size!==teams.length)throw Error('TEAM_DUPLICATE');
 const all=teams.map(t=>overallMetrics(category,t,latePolicy)),ranked=all.filter(r=>r.total&&r.complete&&r.conduct==='ELIGIBLE').sort(compareOverall),out:RankedOverall[]=[];
 for(let i=0;i<ranked.length;){let j=i+1;while(j<ranked.length&&compareOverall(ranked[i]!,ranked[j]!)===0)j++;const tied=j>i+1;out.push(...ranked.slice(i,j).map(r=>({...r,rank:tied?null:i+1,...(tied?{tieStart:i+1}:{}),status:tied?'REVIEW_REQUIRED' as const:'RANKED' as const,reason:tied?'COMMITTEE_TIE_REQUIRED':null})));i=j;}
 out.push(...all.filter(r=>!ranked.includes(r)).map(r=>({...r,rank:null,status:r.conduct==='DISQUALIFIED'?'DISQUALIFIED' as const:r.conduct==='REVIEW_REQUIRED'||!r.total?'REVIEW_REQUIRED' as const:'INCOMPLETE' as const,reason:r.conduct==='DISQUALIFIED'?'COMMITTEE_DISQUALIFIED':r.conduct==='REVIEW_REQUIRED'?'CONDUCT_REVIEW_REQUIRED':!r.total?'MISSING_APPROVAL':'COMPLETION_REQUIRED'})));
 return out;
}
export function rankResearch(teams:readonly ResearchInput[]):Array<ReturnType<typeof researchMetrics>&{teamId:string;rank:number|null;tieStart?:number;reason:string|null}>{
 if(new Set(teams.map(t=>t.teamId)).size!==teams.length)throw Error('TEAM_DUPLICATE');const all=teams.map(t=>({teamId:t.teamId,...researchMetrics(t)})),ranked=all.filter(t=>t.complete&&t.total&&t.discussion).sort((a,b)=>compare(fromExact(b.total!),fromExact(a.total!))||compare(fromExact(b.discussion!),fromExact(a.discussion!)));const rows:Array<(typeof all)[number]&{rank:number|null;tieStart?:number;reason:string|null}>=[];
 for(let i=0;i<ranked.length;){let j=i+1;while(j<ranked.length&&compare(fromExact(ranked[i]!.total!),fromExact(ranked[j]!.total!))===0&&compare(fromExact(ranked[i]!.discussion!),fromExact(ranked[j]!.discussion!))===0)j++;rows.push(...ranked.slice(i,j).map(t=>({...t,rank:j===i+1?i+1:null,...(j>i+1?{tieStart:i+1}:{}),reason:j===i+1?null:'COMMITTEE_TIE_REQUIRED'})));i=j;}
 return [...rows,...all.filter(t=>!ranked.includes(t)).map(t=>({...t,rank:null,reason:t.total?'COMPLETION_REQUIRED':'MISSING_APPROVAL'}))];
}
