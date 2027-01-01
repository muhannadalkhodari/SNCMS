import {roundClock,validElapsed,type RoundKind,type RobotSlot} from './cleanup.ts';
import type {RobotCategory} from './animals.ts';
export interface WaterEvent{id:string;startedMs:number;endedMs:number|null}
export interface CrossEvent{id:string;completedMs:number;outsideBridge:boolean;wholeBaseOppositeBank:boolean}
export interface ResetEvent{id:string;atMs:number;authorized:boolean}
export interface CollisionEvent{id:string;atMs:number;intentional:boolean;action:'NONE'|'WARNING'|'STOP'}
export interface PreventionObservation{owner:RobotSlot;releasedAtMs:number;fullyDelivered:boolean;stationVerified:boolean}
export interface TeamFacts{
 slot:RobotSlot;return:'FULL'|'PARTIAL'|'NONE';leftAfterLastReset:boolean|null;
 waterEvents:readonly WaterEvent[];crossEvents:readonly CrossEvent[];resetEvents:readonly ResetEvent[];collisionEvents:readonly CollisionEvent[];
}
export interface IndividualResult {
 slot:RobotSlot;returnPoints:number;penalties:number;violationCount:number;preventionPoints:number;stopped:boolean;reviewReasons:string[];
}
export function scoreIndividual(category:RobotCategory,kind:RoundKind,facts:TeamFacts,prevention:PreventionObservation|null):IndividualResult{
 const {limitMs}=roundClock(kind);
 const allowed=kind==='SKILLS'||kind==='TIE_BREAK'?['SOLO']:['A','B'];
 if(!allowed.includes(facts.slot)||!['FULL','PARTIAL','NONE'].includes(facts.return)||facts.leftAfterLastReset!==null&&typeof facts.leftAfterLastReset!=='boolean')throw Error('TEAM_FACTS_INVALID');
 const seen=new Set<string>(),reviewReasons:string[]=[];let penalties=0,violationCount=0,stopped=false,stopAt:number|null=null;
 const id=(s:string)=>{if(typeof s!=='string'||s.length<1||s.length>128||seen.has(s))throw Error('VIOLATION_ID_INVALID_OR_DUPLICATE');seen.add(s)};
 const time=(n:unknown)=>{if(!validElapsed(n,limitMs))throw Error('VIOLATION_TIME_INVALID')};
 for(const list of [facts.waterEvents,facts.crossEvents,facts.resetEvents,facts.collisionEvents])if(!Array.isArray(list)||list.length>1000)throw Error('VIOLATION_LIST_INVALID');
 let previousEnd:number|null=-1;
 for(const e of [...facts.waterEvents].sort((a,b)=>a.startedMs-b.startedMs)){
  id(e.id);time(e.startedMs);
  if(e.endedMs!==null){time(e.endedMs);if(e.endedMs<=e.startedMs)throw Error('WATER_EVENT_INVALID')}
  // Contiguous episodes are a single incident; an open episode cannot have another.
  if(previousEnd===null||e.startedMs<=previousEnd)throw Error('WATER_EPISODE_OVERLAP');
  previousEnd=e.endedMs;penalties++;violationCount++;
 }
 for(const e of facts.crossEvents){
  id(e.id);time(e.completedMs);
  if(typeof e.outsideBridge!=='boolean'||typeof e.wholeBaseOppositeBank!=='boolean')throw Error('CROSS_EVENT_INVALID');
  if(e.outsideBridge&&e.wholeBaseOppositeBank){penalties+=3;violationCount++}
 }
 for(const e of facts.resetEvents){
  id(e.id);time(e.atMs);if(typeof e.authorized!=='boolean')throw Error('RESET_EVENT_INVALID');
  if(!e.authorized)reviewReasons.push('RESET_AUTHORIZATION_REQUIRED');
  penalties+=5;violationCount++;
 }
 let intentional=0;
 for(const e of [...facts.collisionEvents].sort((a,b)=>a.atMs-b.atMs)){
  id(e.id);time(e.atMs);
  if(typeof e.intentional!=='boolean'||!['NONE','WARNING','STOP'].includes(e.action))throw Error('COLLISION_EVENT_INVALID');
  if(!e.intentional){if(e.action!=='NONE')reviewReasons.push('UNINTENTIONAL_COLLISION_ACTION');continue}
  intentional++;violationCount++;
  if(intentional===1&&e.action!=='WARNING'||intentional===2&&e.action!=='STOP'||intentional>2)reviewReasons.push('COLLISION_ACTION_REVIEW');
  if(e.action==='STOP'){stopped=true;stopAt??=e.atMs;}
 }
 if(stopAt!==null&&(facts.waterEvents.some(e=>e.startedMs>stopAt!)||facts.crossEvents.some(e=>e.completedMs>stopAt!)||facts.resetEvents.some(e=>e.atMs>stopAt!)))reviewReasons.push('EVENT_AFTER_STOP');
 let returnPoints=facts.return==='FULL'?10:facts.return==='PARTIAL'?4:0;
 if(facts.resetEvents.length>0){
  if(facts.leftAfterLastReset===null&&returnPoints>0)reviewReasons.push('RETURN_AFTER_RESET_EVIDENCE_REQUIRED');
  if(facts.leftAfterLastReset!==true)returnPoints=0;
 }else if(facts.leftAfterLastReset!==null)reviewReasons.push('RESET_RETURN_WITHOUT_RESET');
 let preventionPoints=0;
 if(prevention!==null){
  if(category!=='UNI'||!allowed.includes(prevention.owner)||!validElapsed(prevention.releasedAtMs,limitMs)||typeof prevention.fullyDelivered!=='boolean'||typeof prevention.stationVerified!=='boolean')throw Error('PREVENTION_OBSERVATION_INVALID');
  if(prevention.owner===facts.slot&&prevention.fullyDelivered&&prevention.stationVerified){preventionPoints=20;if(stopAt!==null&&prevention.releasedAtMs>stopAt)reviewReasons.push('PREVENTION_AFTER_STOP')}
 }
 return {slot:facts.slot,returnPoints,penalties,violationCount,preventionPoints,stopped,reviewReasons};
}
