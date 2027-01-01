export type SubmissionKind='PROFILE'|'ENGINEERING'|'RESEARCH_REPORT'|'RESEARCH_SLIDES'|'SOCIAL_C1'|'SOCIAL_C2'|'SOCIAL_C3'|'SOCIAL_C4';
export type DeadlineStatus='ON_TIME'|'LATE_24H'|'RECOVERY_ZERO'|'MISSED'|'REVIEW_REQUIRED';
export const utcInstant=(s:string|null|undefined):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString()===s;
/** Convert an explicitly verified local wall clock to UTC; refuse non-existent/ambiguous DST clocks. */
export function localToUtc(wall:string,timeZone:string){
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(wall))throw Error('INVALID_LOCAL_TIME');
 const nominal=Date.parse(wall+'Z');if(Number.isNaN(nominal)||new Date(nominal).toISOString().slice(0,19)!==wall)throw Error('INVALID_LOCAL_TIME');
 const f=new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
 const format=(ms:number)=>f.format(new Date(ms)).replace(' ','T');
 const candidates:number[]=[];
 // Time-zone offsets in contemporary use are multiples of 15 minutes. Never guess a DST fold.
 for(let offset=-14*60;offset<=14*60;offset+=15){const candidate=nominal-offset*60_000;if(format(candidate)===wall)candidates.push(candidate);}
 if(candidates.length!==1)throw Error('LOCAL_TIME_REVIEW_REQUIRED');
 return new Date(candidates[0]!).toISOString();
}
export interface DeadlinePolicy {kind:SubmissionKind;cutoffUtc:string|null;catchupEndUtc:string|null;boundary:'INCLUSIVE'|'EXCLUSIVE'|null}
export function classifyDeadline(sourceAt:string|null,verified:boolean,policy:DeadlinePolicy):{status:DeadlineStatus;completionCandidate:boolean}{
 const review={status:'REVIEW_REQUIRED',completionCandidate:false} as const;
 if(!verified||!utcInstant(sourceAt)||!utcInstant(policy.cutoffUtc)||!policy.boundary)return review;
 const source=Date.parse(sourceAt),cutoff=Date.parse(policy.cutoffUtc);
 if(source<cutoff||(source===cutoff&&policy.boundary==='INCLUSIVE'))return {status:'ON_TIME',completionCandidate:true};
 if(policy.kind==='SOCIAL_C1'||policy.kind==='SOCIAL_C2'){
  if(source-cutoff<86_400_000)return {status:'LATE_24H',completionCandidate:true};
  if(!utcInstant(policy.catchupEndUtc)||Date.parse(policy.catchupEndUtc)<cutoff)return review;
  const end=Date.parse(policy.catchupEndUtc);
  return source<end||(source===end&&policy.boundary==='INCLUSIVE')?{status:'RECOVERY_ZERO',completionCandidate:true}:{status:'MISSED',completionCandidate:false};
 }
 if(policy.kind==='SOCIAL_C3'||policy.kind==='SOCIAL_C4')return {status:'MISSED',completionCandidate:false};
 // No invented late penalty or exception for other submissions.
 return review;
}
