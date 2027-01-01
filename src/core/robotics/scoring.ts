import {scoreCleanup,type DrawCleanupPiece,type CleanupFacts,type RoundKind,type RobotSlot} from './cleanup.ts';
import {scoreAnimals,type RobotCategory,type AnimalFacts} from './animals.ts';
import {scoreIndividual,type TeamFacts,type PreventionObservation} from './individual.ts';
export interface SharedFacts{cleanup:CleanupFacts;animals:AnimalFacts;prevention:PreventionObservation|null}
export interface ScoreBreakdown{slot:RobotSlot;cleanup:number;fast:number;animalNet:number;balance:number;wastePenalty:number;returnPoints:number;individualPenalties:number;prevention:number;violations:number;raw:number;previewScore:number;score:number|null}
export function scoreRound(category:RobotCategory,kind:RoundKind,draw:readonly DrawCleanupPiece[],shared:SharedFacts,teams:readonly TeamFacts[]){
 const expected=kind==='SKILLS'||kind==='TIE_BREAK'?['SOLO']:['A','B'];
 if(teams.length!==expected.length||new Set(teams.map(t=>t.slot)).size!==expected.length||!expected.every(slot=>teams.some(t=>t.slot===slot)))throw Error('TEAM_SET_INVALID');
 const clean=scoreCleanup(draw,shared.cleanup,kind),animals=scoreAnimals(category,shared.animals);
 const individuals=teams.map(t=>scoreIndividual(category,kind,t,shared.prevention));
 const reviewReasons=[...clean.reviewReasons,...animals.reviewReasons,...individuals.flatMap(i=>i.reviewReasons.map(r=>i.slot+':'+r))];
 if(shared.animals.observations.length>0&&!clean.animalReleaseAllowed)reviewReasons.push('ANIMAL_RELEASE_UNVERIFIED');
 if(shared.prevention?.fullyDelivered&&shared.prevention.stationVerified&&shared.animals.brownOnSummit!==false)reviewReasons.push('PREVENTION_SUMMIT_CONFLICT');
 for(const t of teams){const stop=t.collisionEvents.find(e=>e.action==='STOP');if(stop&&shared.cleanup.pieces.some(e=>e.owner===t.slot&&e.releasedAtMs>stop.atMs))reviewReasons.push(t.slot+':CLEANUP_AFTER_STOP')}
 // T03 specifically compares net cleanup/prevention/animals/return/violations, not speed or balance.
 const fast=kind==='TIE_BREAK'?0:clean.fastBonus,balance=kind==='TIE_BREAK'?0:animals.balance,max=category==='SCHOOL'?200:250;
 const breakdown=individuals.map(i=>{
  const cleanup=clean.points[i.slot],raw=cleanup+fast+animals.net+balance-clean.wastePenalty+i.returnPoints+i.preventionPoints-i.penalties;
  if(raw>max)reviewReasons.push(i.slot+':ROUND_MAX_EXCEEDED');
  return {slot:i.slot,cleanup,fast,animalNet:animals.net,balance,wastePenalty:clean.wastePenalty,returnPoints:i.returnPoints,individualPenalties:i.penalties,prevention:i.preventionPoints,violations:i.violationCount,raw,previewScore:Math.max(0,raw)};
 });
 const reasons=[...new Set(reviewReasons)].sort(),ready=reasons.length===0;
 return {status:ready?'CALCULATED' as const:'REVIEW_REQUIRED' as const,reviewReasons:reasons,
   breakdown:breakdown.map(b=>({...b,score:ready?b.previewScore:null}) satisfies ScoreBreakdown)};
}
