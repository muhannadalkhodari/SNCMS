import {stmt,type Database} from '../db/port.ts';
import {compare,frac,fromExact,exact,minus,plus,type Exact} from './exact.ts';
export type Challenge='C1'|'C2'|'C3'|'C4';
type Deadline='ON_TIME'|'LATE_24H'|'RECOVERY_ZERO'|'MISSED'|'REVIEW_REQUIRED';
export interface RevisionEvidence {id:string;sourceAt:string|null;number:number;accessibility:'VALID'|'INVALID'|'REVIEW_REQUIRED';deadlineStatus:Deadline;timeProvenance:'PROVIDER_VERIFIED'|'MANUAL_EVIDENCE'|'UNVERIFIED'}
export interface ApprovedMark{submissionRevisionId:string|null;score:Exact;approvalId:string}
export interface SocialChallengeResult{challenge:Challenge;status:'SCORED'|'ZERO'|'REVIEW_REQUIRED';completion:boolean|null;onTime:boolean;score:Exact|null;sourceRevisionId:string|null;approvalId:string|null;sourceAt:string|null;secondsLate:number|null;reason:string|null}
/** Q07: never replace a valid on-time version with a later overdue version. */
export function chooseRevision(challenge:Challenge,revisions:readonly RevisionEvidence[]){
 const accessible=revisions.filter(r=>r.accessibility==='VALID'&&r.timeProvenance!=='UNVERIFIED'&&r.sourceAt!==null);
 const latest=(list:RevisionEvidence[])=>list.sort((a,b)=>b.sourceAt!.localeCompare(a.sourceAt!)||b.number-a.number)[0]??null;
 const timely=latest(accessible.filter(r=>r.deadlineStatus==='ON_TIME'));if(timely)return timely;
 if(challenge==='C1'||challenge==='C2')return latest(accessible.filter(r=>r.deadlineStatus==='LATE_24H'||r.deadlineStatus==='RECOVERY_ZERO'));
 return null;
}
export function socialChallenge(challenge:Challenge,revisions:readonly RevisionEvidence[],approved:readonly ApprovedMark[],cutoffUtc:string|null,windowClosed:boolean):SocialChallengeResult{
 const selected=chooseRevision(challenge,revisions),base={challenge,completion:null,onTime:false,score:null,sourceRevisionId:selected?.id??null,approvalId:null,sourceAt:selected?.sourceAt??null,secondsLate:null,reason:null};
 if(!selected){
  if(revisions.some(r=>r.accessibility==='REVIEW_REQUIRED'||r.deadlineStatus==='REVIEW_REQUIRED'||r.timeProvenance==='UNVERIFIED')||!windowClosed)return {...base,status:'REVIEW_REQUIRED',reason:'SUBMISSION_REVIEW_REQUIRED'};
  return {...base,status:'ZERO',completion:false,score:exact(frac(0n)),reason:'MISSED'};
 }
 const late=cutoffUtc&&selected.sourceAt?Math.max(0,(Date.parse(selected.sourceAt)-Date.parse(cutoffUtc))/1000):null;
 const timed={...base,onTime:selected.deadlineStatus==='ON_TIME',secondsLate:Number.isFinite(late)?late:null};
 if(selected.deadlineStatus==='RECOVERY_ZERO')return {...timed,status:'ZERO',score:exact(frac(0n)),completion:true,reason:'RECOVERY_ZERO'};
 const approval=approved.find(x=>x.submissionRevisionId===selected.id);
 if(!approval)return {...timed,status:'REVIEW_REQUIRED',reason:'EVALUATION_REVISION_REQUIRED',completion:true};
 const raw=fromExact(approval.score);if(compare(raw,frac(0n))<0||compare(raw,frac(25n))>0)throw Error('SOCIAL_BOUND');
 const adjusted=selected.deadlineStatus==='LATE_24H'?minus(raw,frac(5n)):raw;
 return {...timed,status:'SCORED',score:exact(compare(adjusted,frac(0n))<0?frac(0n):adjusted),approvalId:approval.approvalId,completion:true};
}
export interface SocialRankingInput {teamId:string;challenges:readonly SocialChallengeResult[]}
export interface LateDaysPolicy{method:'CEIL_24H'|'FLOOR_24H';missing:'EXCLUDE'|'REVIEW_REQUIRED';decisionRef:string}
function summary(t:SocialRankingInput,policy:LateDaysPolicy|null){
 if(t.challenges.length!==4||new Set(t.challenges.map(c=>c.challenge)).size!==4)throw Error('CHALLENGES_REQUIRED');
 const total=t.challenges.every(c=>c.score!==null)?exact(t.challenges.reduce((n,c)=>plus(n,fromExact(c.score!)),frac(0n))):null;
 const onTime=t.challenges.filter(c=>c.onTime).length,complete=t.challenges.every(c=>c.completion===true);
 const late=t.challenges.filter(c=>c.completion===true&&!c.onTime);
 let days:number|null=0;
 if(late.length||t.challenges.some(c=>c.completion===false)){
  if(!policy||!policy.decisionRef?.trim()||!['CEIL_24H','FLOOR_24H'].includes(policy.method)||late.some(c=>c.secondsLate===null)||t.challenges.some(c=>c.completion===false)&&policy.missing!=='EXCLUDE')days=null;
  else days=late.reduce((n,c)=>n+(policy.method==='CEIL_24H'?Math.ceil(c.secondsLate!/86400):Math.floor(c.secondsLate!/86400)),0);
 }
 return {teamId:t.teamId,total,onTime,complete,days};
}
export function rankSocial(teams:readonly SocialRankingInput[],policy:LateDaysPolicy|null){
 if(new Set(teams.map(t=>t.teamId)).size!==teams.length)throw Error('TEAM_DUPLICATE');const all=teams.map(t=>summary(t,policy)),out:({teamId:string;total:Exact|null;onTime:number;complete:boolean;days:number|null;rank:number|null;tieStart?:number;reason:string|null})[]=[];
 const ranked=all.filter(t=>t.total!==null).sort((a,b)=>compare(fromExact(b.total!),fromExact(a.total!))||b.onTime-a.onTime);
 let rank=1;
 for(let i=0;i<ranked.length;){const a=ranked[i]!;let j=i+1;while(j<ranked.length&&compare(fromExact(ranked[j]!.total!),fromExact(a.total!))===0&&ranked[j]!.onTime===a.onTime)j++;
  const g=ranked.slice(i,j);if(g.length>1&&g.some(t=>t.days===null)){out.push(...g.map(t=>({...t,rank:null,reason:'LATE_DAYS_POLICY_REQUIRED'})));rank+=g.length;}
  else {g.sort((x,y)=>(x.days??0)-(y.days??0)||x.teamId.localeCompare(y.teamId));for(let k=0;k<g.length;){let l=k+1;while(l<g.length&&g[l]!.days===g[k]!.days)l++;const tied=l-k>1;out.push(...g.slice(k,l).map(t=>({...t,rank:tied?null:rank,...(tied?{tieStart:rank}:{}),reason:tied?'COMMITTEE_TIE_REQUIRED':null})));rank+=l-k;k=l}}
  i=j;
 }
 out.push(...all.filter(t=>t.total===null).map(t=>({...t,rank:null,reason:'EVALUATION_REVIEW_REQUIRED'})));return out;
}
export async function readSocialTeam(db:Database,teamId:string,seasonId:string,ruleVersionId:string,windowClosed:boolean){
 const results=[];
 for(const challenge of ['C1','C2','C3','C4'] as const){
  const rows=await db.query<{id:string;source_at:string|null;number:number;time_provenance:RevisionEvidence['timeProvenance'];accessibility:RevisionEvidence['accessibility']|null;deadline_status:Deadline|null}>(stmt(`SELECT r.id,r.source_at,r.number,r.time_provenance,v.accessibility,v.deadline_status FROM submission s JOIN submission_rev r ON r.submission_id=s.id AND r.season_id=s.season_id LEFT JOIN submission_verification v ON v.submission_rev_id=r.id AND v.revision=(SELECT MAX(x.revision) FROM submission_verification x WHERE x.submission_rev_id=r.id)
 WHERE s.team_id=? AND s.season_id=? AND s.kind=? AND r.rule_version_id=?`,teamId,seasonId,'SOCIAL_'+challenge,ruleVersionId));
  const marks=await db.query<{id:string;score_n:string;score_d:string;submission_rev_id:string|null}>(stmt("SELECT id,score_n,score_d,submission_rev_id FROM evaluation_approval e WHERE team_id=? AND season_id=? AND department='SOCIAL' AND component=? AND rule_version_id=? AND NOT EXISTS(SELECT 1 FROM evaluation_correction_request c WHERE c.prior_approval_id=e.id AND c.closed_at IS NULL) AND revision=(SELECT MAX(x.revision) FROM evaluation_approval x WHERE x.team_id=e.team_id AND x.department=e.department AND x.component=e.component AND x.rule_version_id=e.rule_version_id)",teamId,seasonId,challenge,ruleVersionId));
  const cutoff=(await db.query<{at_utc:string|null}>(stmt(`SELECT m.at_utc FROM milestone m JOIN team t ON t.id=? AND t.season_id=m.season_id WHERE m.season_id=? AND m.rule_version_id=? AND m.kind=? AND (m.category_id IS NULL OR m.category_id=t.category_id) ORDER BY m.category_id IS NULL LIMIT 1`,teamId,seasonId,ruleVersionId,challenge==='C3'||challenge==='C4'?'DAY1_END':'SOCIAL_'+challenge)))[0]?.at_utc??null;
  results.push(socialChallenge(challenge,rows.map(r=>({id:r.id,sourceAt:r.source_at,number:r.number,timeProvenance:r.time_provenance,accessibility:r.accessibility??'REVIEW_REQUIRED',deadlineStatus:r.deadline_status??'REVIEW_REQUIRED'})),marks.map(m=>({submissionRevisionId:m.submission_rev_id,score:{numerator:m.score_n,denominator:m.score_d},approvalId:m.id})),cutoff,windowClosed));
 }
 return results;
}
