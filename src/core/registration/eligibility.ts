import type {RosterPayload} from './form2.ts';
export interface Policy {category:'SCHOOL'|'UNI';ageRefDate:string;minRoster:number;maxRoster:number}
export interface VerifiedEvidence {residency:boolean|null;enrolled:boolean|null;supervisorAge18:boolean|null;supervisorAttendance:boolean|null}
export type Eligibility = {status:'ELIGIBLE'|'INELIGIBLE'|'REVIEW_REQUIRED';reasons:string[]};
export function ageOn(date:string,reference:string):number|null{
  const valid=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
  if(!valid(date)||!valid(reference)||date>reference)return null;
  const years=Number(reference.slice(0,4))-Number(date.slice(0,4));
  return years-(reference.slice(5)<date.slice(5)?1:0);
}
function grade(raw:string){
  const normalized=raw.normalize('NFKC').replace(/[٠-٩]/g,x=>String(x.charCodeAt(0)-0x660)).replace(/[۰-۹]/g,x=>String(x.charCodeAt(0)-0x6f0)).trim();
  return /^\d{1,2}$/.test(normalized)?Number(normalized):null;
}
/** Pure evaluation of verified evidence. No decision or automatic disqualification is made. */
export function assessRoster(payload:RosterPayload,policy:Policy,evidence:VerifiedEvidence):Eligibility{
  const fail=new Set<string>(),review=new Set<string>();
  if(payload.declaredCount!==payload.members.length||payload.members.length<policy.minRoster||payload.members.length>policy.maxRoster)fail.add('ROSTER_COUNT');
  if(evidence.residency===false)fail.add('RESIDENCY');else if(evidence.residency!==true)review.add('VERIFY_RESIDENCY');
  if(evidence.enrolled===false)fail.add('ENROLLMENT');else if(evidence.enrolled!==true)review.add('VERIFY_ENROLLMENT');
  if(ageOn(policy.ageRefDate,policy.ageRefDate)!==0)review.add('AGE_REFERENCE_UNSET');
  const seen=new Set<string>();
  for(const member of payload.members){
    const key=JSON.stringify([member.name.normalize('NFKC').trim(),member.birthDateRaw]);
    if(seen.has(key))review.add('DUPLICATE_MEMBER');seen.add(key);
    if(!member.name||!member.institution)review.add('MISSING_MEMBER_EVIDENCE');
    const age=ageOn(member.birthDateRaw,policy.ageRefDate),year=grade(member.gradeRaw);
    if(age===null)review.add('VERIFY_BIRTH_DATE');
    else if(policy.category==='SCHOOL'&&age>18)fail.add('SCHOOL_AGE_MAX');
    else if(policy.category==='UNI'&&age<18)fail.add('UNI_AGE_MIN');
    if(year===null)review.add('VERIFY_GRADE_YEAR');
    else if(policy.category==='SCHOOL'&&(year<8||year>12))fail.add('SCHOOL_GRADE');
    else if(policy.category==='UNI'&&(year<1||year>6))review.add('VERIFY_UNI_YEAR');
  }
  if(policy.category==='SCHOOL'){
    if(!payload.supervisor)fail.add('SCHOOL_SUPERVISOR_REQUIRED');
    else if(!payload.supervisor.name||!payload.supervisor.phone||!payload.supervisor.ageConfirmation)review.add('VERIFY_SUPERVISOR');
    if(evidence.supervisorAge18===false)fail.add('SUPERVISOR_AGE');else if(evidence.supervisorAge18!==true)review.add('VERIFY_SUPERVISOR_AGE');
    if(evidence.supervisorAttendance!==true)review.add('VERIFY_SUPERVISOR_ATTENDANCE');
  }
  return {status:fail.size?'INELIGIBLE':review.size?'REVIEW_REQUIRED':'ELIGIBLE',reasons:[...fail,...review].sort()};
}
