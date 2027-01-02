import {sha256} from '../auth/crypto.ts';
import {utcInstant} from '../operations/deadlines.ts';
export interface ScheduleTeam {id:string;categoryId:string}
export interface TimeSlot {id:string;resourceId:string;startsAt:string;endsAt:string}
export interface Busy {teamId?:string;resourceId?:string;startsAt:string;endsAt:string}
export interface Pair {categoryId:string;teamA:string;teamB:string;kind:'NORMAL'|'SUPPORT';countA:boolean;countB:boolean;wave?:number}
export interface ScheduledPair extends Pair {slot:TimeSlot}
export interface ScheduleProposal {matches:ScheduledPair[];unresolved:Pair[];unpairedTeams:string[];seed:string}
const minRoundMs=150_000;
async function order(teams:ScheduleTeam[],seed:string){
 const decorated=await Promise.all(teams.map(async t=>({t,hash:await sha256(JSON.stringify([seed,t.categoryId,t.id]))})));
 return decorated.sort((a,b)=>a.hash.localeCompare(b.hash)||a.t.id.localeCompare(b.t.id)).map(x=>x.t);
}
/** Four degree-counted appearances per team; even/odd rosters supported without artificial fifth rounds.
 * For odd n>=5, cycle offsets 1 and 2 form a simple 4-regular graph. For n=2 or 3, repeats unavoidable. */
export async function buildPairs(teams:readonly ScheduleTeam[],seed:string){
 if(!seed||seed.length>128||new Set(teams.map(t=>t.id)).size!==teams.length)throw Error('INVALID_TEAMS');
 const grouped=new Map<string,ScheduleTeam[]>();for(const t of teams){if(!t.id||!t.categoryId)throw Error('INVALID_TEAM');const group=grouped.get(t.categoryId)??[];group.push(t);grouped.set(t.categoryId,group)}
 const result:Pair[]=[],unpairedTeams:string[]=[];
 for(const [categoryId,group] of [...grouped.entries()].sort(([a],[b])=>a.localeCompare(b))){
  const ids=(await order(group,seed)).map(x=>x.id),n=ids.length;
  const add=(teamA:string,teamB:string,wave?:number)=>result.push({categoryId,teamA,teamB,kind:'NORMAL',countA:true,countB:true,...(wave?{wave}:{})});
  if(n===1){unpairedTeams.push(ids[0]!);continue}
  if(n%2===0){
   const ring=[...ids];for(let wave=0;wave<4;wave++){for(let i=0;i<n/2;i++)add(ring[i]!,ring[n-1-i]!,wave+1);ring.splice(1,0,ring.pop()!);}
  }else if(n===3){for(let k=0;k<2;k++)for(let i=0;i<n;i++)add(ids[i]!,ids[(i+1)%n]!);}
  else{for(const offset of [1,2])for(let i=0;i<n;i++)add(ids[i]!,ids[(i+offset)%n]!);}
 }
 return {pairs:result,unpairedTeams};
}
const time=(s:string)=>Date.parse(s);
function validWindow(s:{startsAt:string;endsAt:string}){return utcInstant(s.startsAt)&&utcInstant(s.endsAt)&&time(s.endsAt)>time(s.startsAt)}
function conflicts(a:{startsAt:string;endsAt:string},b:{startsAt:string;endsAt:string},buffer=0){return time(a.startsAt)<time(b.endsAt)+buffer&&time(b.startsAt)<time(a.endsAt)+buffer}
export function schedulePairs(pairs:readonly Pair[],slots:readonly TimeSlot[],busy:readonly Busy[],minimumRestMs:number){
 if(!Number.isSafeInteger(minimumRestMs)||minimumRestMs<0||slots.some(s=>!validWindow(s)||time(s.endsAt)-time(s.startsAt)<minRoundMs)||busy.some(b=>!validWindow(b)||(!b.resourceId&&!b.teamId))||new Set(slots.map(s=>s.id)).size!==slots.length)throw Error('INVALID_SCHEDULE_INPUT');
 const ordered=[...slots].sort((a,b)=>a.startsAt.localeCompare(b.startsAt)||a.resourceId.localeCompare(b.resourceId)||a.id.localeCompare(b.id));
 const remaining=[...pairs],matches:ScheduledPair[]=[];
 for(const slot of ordered){
  if(busy.some(b=>b.resourceId===slot.resourceId&&conflicts(slot,b)))continue;
  if(matches.some(m=>m.slot.resourceId===slot.resourceId&&conflicts(slot,m.slot)))continue;
  const allowed=(p:Pair)=>![p.teamA,p.teamB].some(t=>busy.some(b=>b.teamId===t&&conflicts(slot,b,minimumRestMs))||matches.some(m=>(m.teamA===t||m.teamB===t)&&conflicts(slot,m.slot,minimumRestMs)));
  const i=remaining.findIndex(allowed);
  if(i>=0){const p=remaining.splice(i,1)[0]!;matches.push({...p,slot})}
 }
 return {matches,unresolved:remaining};
}
export async function proposeSchedule(teams:readonly ScheduleTeam[],slots:readonly TimeSlot[],busy:readonly Busy[],seed:string,minimumRestMs=0):Promise<ScheduleProposal>{
 const {pairs,unpairedTeams}=await buildPairs(teams,seed);
 const schedule=schedulePairs(pairs,slots,busy,minimumRestMs);
 return {...schedule,unpairedTeams,seed};
}
/** Support round only for an actual missing counted round. Fifth support is never included in helper ranking. */
export function supportPair(needing:ScheduleTeam,helper:ScheduleTeam,counts:{needingCounted:number;helperCounted:number;helperSupport:number}):Pair{
 if(needing.id===helper.id||needing.categoryId!==helper.categoryId||!Number.isInteger(counts.needingCounted)||counts.needingCounted<0||counts.needingCounted>=4||counts.helperCounted!==4||counts.helperSupport!==0)throw Error('SUPPORT_REVIEW_REQUIRED');
 return {categoryId:needing.categoryId,teamA:needing.id,teamB:helper.id,kind:'SUPPORT',countA:true,countB:false};
}
export function validateSchedule(matches:readonly ScheduledPair[],busy:readonly Busy[],minimumRestMs:number){
 const problems:string[]=[];
 for(let i=0;i<matches.length;i++){
  const x=matches[i]!;
  if(x.teamA===x.teamB||!validWindow(x.slot)||time(x.slot.endsAt)-time(x.slot.startsAt)<minRoundMs)problems.push('INVALID_MATCH');
  if(x.kind==='NORMAL'&&(!x.countA||!x.countB)||x.kind==='SUPPORT'&&(!x.countA||x.countB))problems.push('INVALID_COUNT_FLAGS');
  if(busy.some(b=>(b.resourceId===x.slot.resourceId&&conflicts(x.slot,b))||((b.teamId===x.teamA||b.teamId===x.teamB)&&conflicts(x.slot,b,minimumRestMs))))problems.push('EXTERNAL_BOOKING_CONFLICT');
  for(let j=0;j<i;j++){
   const y=matches[j]!;
   if(x.slot.id===y.slot.id||x.slot.resourceId===y.slot.resourceId&&conflicts(x.slot,y.slot))problems.push('RESOURCE_CONFLICT');
   if([x.teamA,x.teamB].some(t=>t===y.teamA||t===y.teamB)&&conflicts(x.slot,y.slot,minimumRestMs))problems.push('TEAM_CONFLICT');
  }
 }
 const counted=new Map<string,number>(),support=new Map<string,number>();
 for(const m of matches){for(const [id,count] of [[m.teamA,m.countA],[m.teamB,m.countB]] as const){const map=count?counted:support;map.set(id,(map.get(id)??0)+1)}}
 if([...counted.values()].some(x=>x>4)||[...support.entries()].some(([id,n])=>n>1||(counted.get(id)??0)!==4))problems.push('EXCESS_ROUNDS');
 return [...new Set(problems)];
}
