import type {RobotCategory} from './animals.ts';
export type CountedResult={state:'PLAYED';score:number;violations:number}|{state:'MISSED'};
export interface RankingInput {teamId:string;engineeringOnTime:boolean;results:readonly CountedResult[];tieBreakOrder?:number}
export interface RankingMetrics {teamId:string;played:number;complete:boolean;total:number|null;dropped:number|null;best:number|null;violations:number;normalized:{numerator:number;denominator:number}|null}
export function roboticsMetrics(category:RobotCategory,team:RankingInput):RankingMetrics{
 const max=category==='SCHOOL'?200:250;
 if(!team.teamId||team.results.length>4)throw Error('RANK_INPUT_INVALID');
 const played=team.results.filter((x):x is Extract<CountedResult,{state:'PLAYED'}>=>x.state==='PLAYED');
 for(const p of played)if(!Number.isSafeInteger(p.score)||p.score<0||p.score>max||!Number.isSafeInteger(p.violations)||p.violations<0)throw Error('ROUND_SCORE_INVALID');
 const sorted=played.map(p=>p.score).sort((a,b)=>b-a),total=sorted.length>=3?sorted.slice(0,3).reduce((a,b)=>a+b,0):null;
 return {teamId:team.teamId,played:played.length,complete:played.length>=3&&team.engineeringOnTime,total,dropped:sorted.length===4?sorted[3]!:null,best:sorted[0]??null,violations:played.reduce((n,p)=>n+p.violations,0),normalized:total===null?null:{numerator:total*100,denominator:3*max}};
}
export interface RankedRobotics extends RankingMetrics {rank:number|null;status:'RANKED'|'REVIEW_REQUIRED'|'INCOMPLETE';reason:string|null}
export function rankRobotics(category:RobotCategory,teams:readonly RankingInput[]):RankedRobotics[]{
 if(new Set(teams.map(t=>t.teamId)).size!==teams.length)throw Error('TEAM_DUPLICATE');
 const resolved=new Map(teams.map(t=>[t.teamId,t.tieBreakOrder]));const m=teams.map(t=>roboticsMetrics(category,t));const eligible=m.filter(t=>t.complete&&t.total!==null);const rows:RankedRobotics[]=[];
 const groups=new Map<number,RankingMetrics[]>();for(const t of eligible){const g=groups.get(t.total!)??[];g.push(t);groups.set(t.total!,g)}
 let nextRank=1;
 for(const [,g] of [...groups.entries()].sort(([a],[b])=>b-a)){
  // Q06: do not invent a missing fourth-round value.
  if(g.length>1&&g.some(t=>t.dropped===null)){rows.push(...g.sort((a,b)=>a.teamId.localeCompare(b.teamId)).map(t=>({...t,rank:null,status:'REVIEW_REQUIRED' as const,reason:'MISSING_FOURTH_TIE'})));nextRank+=g.length;continue;}
  const sorted=g.sort((a,b)=>(b.dropped??0)-(a.dropped??0)||(b.best??0)-(a.best??0)||a.violations-b.violations||a.teamId.localeCompare(b.teamId));
  for(let i=0;i<sorted.length;){let j=i+1;const a=sorted[i]!;while(j<sorted.length&&sorted[j]!.dropped===a.dropped&&sorted[j]!.best===a.best&&sorted[j]!.violations===a.violations)j++;
   const group=sorted.slice(i,j),tied=group.length>1,ord=group.map(t=>resolved.get(t.teamId)),settled=tied&&ord.every(n=>Number.isSafeInteger(n)&&Number(n)>=1&&Number(n)<=group.length)&&new Set(ord).size===group.length;
   if(settled)rows.push(...group.sort((a,b)=>resolved.get(a.teamId)!-resolved.get(b.teamId)!).map((t,k)=>({...t,rank:nextRank+k,status:'RANKED' as const,reason:null})));
   else rows.push(...group.map(t=>({...t,rank:tied?null:nextRank,status:tied?'REVIEW_REQUIRED' as const:'RANKED' as const,reason:tied?'TIE_BREAK_REQUIRED':null})));nextRank+=group.length;i=j;
  }
 }
 rows.push(...m.filter(t=>!t.complete||t.total===null).map(t=>({...t,rank:null,status:'INCOMPLETE' as const,reason:'COMPLETION_REQUIRED'})));
 return rows;
}
export function compareSoloTieBreak(a:number,b:number){if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<0||b<0)throw Error('TIE_BREAK_SCORE_INVALID');return a===b?'REPEAT_SHARED_DRAW':a>b?'A':'B'}
