import {bounded,compare,decimal,display,exact,frac,fromExact,multipleOf,over,plus,type Exact,type Fraction} from './exact.ts';
export const RESEARCH_MAX={REPORT:35,PRESENTATION:15,DISCUSSION:50} as const;
export type ResearchComponent=keyof typeof RESEARCH_MAX;
export interface AggregationPolicy{method:'COMMITTEE'|'MEAN'|'MEDIAN';decisionRef:string;quantum?:string}
export interface ResearchCandidate{status:'READY'|'PENDING'|'REVIEW_REQUIRED';value:Exact|null;display:string|null;reason:string|null}
export function researchScore(component:ResearchComponent,value:string){if(!Object.hasOwn(RESEARCH_MAX,component))throw Error('INVALID_COMPONENT');return exact(bounded(value,RESEARCH_MAX[component]))}
export function aggregateExact(values:readonly Exact[],max:number,policy:AggregationPolicy|null,committeeValue?:string):ResearchCandidate{
 const pending=(reason:string,status:'PENDING'|'REVIEW_REQUIRED'='REVIEW_REQUIRED'):ResearchCandidate=>({status,value:null,display:null,reason});
 if(!values.length)return pending('MISSING_CARD','PENDING');
 const f=values.map(fromExact);
 if(f.some(x=>compare(x,frac(0n))<0||compare(x,frac(BigInt(max)))>0))throw Error('SCORE_BOUND');
 let value:Fraction;
 if(values.length===1)value=f[0]!;
 else {
  if(!policy||!['COMMITTEE','MEAN','MEDIAN'].includes(policy.method)||!policy.decisionRef?.trim())return pending('AGGREGATION_POLICY_REQUIRED');
  if(policy.method==='COMMITTEE'){if(committeeValue===undefined)return pending('COMMITTEE_SCORE_REQUIRED');value=bounded(committeeValue,max)}
  else if(policy.method==='MEAN')value=over(f.reduce(plus,frac(0n)),frac(BigInt(f.length)));
  else{const sorted=f.sort(compare),mid=Math.floor(sorted.length/2);value=sorted.length%2?sorted[mid]!:over(plus(sorted[mid-1]!,sorted[mid]!),frac(2n));}
 }
 if(policy?.quantum){const step=decimal(policy.quantum);if(!multipleOf(value,step))return pending('SCORE_QUANTUM_REVIEW')}
 else if(value.d!==1n)return pending('SCORE_QUANTUM_REQUIRED');
 return {status:'READY',value:exact(value),display:display(value),reason:null};
}
export function researchTotal(report:Exact,presentation:Exact,discussion:Exact){
 const pieces=[report,presentation,discussion].map(fromExact);
 for(const [i,x] of pieces.entries())if(compare(x,frac(0n))<0||compare(x,frac(BigInt([35,15,50][i]!)))>0)throw Error('SCORE_BOUND');
 return exact(pieces.reduce(plus,frac(0n)));
}
