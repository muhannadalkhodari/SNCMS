export type RobotSlot='A'|'B'|'SOLO';
export type RoundKind='NORMAL'|'SUPPORT'|'TIE_BREAK'|'SKILLS';
export type CleanupKind='FIRE'|'WASTE';
export interface DrawCleanupPiece {pieceCode:string;kind:CleanupKind}
export interface CleanupObservation {
 pieceCode:string; owner:RobotSlot;
 // G01: entirely inside delivery area, released, and station official verified removal.
 releasedAtMs:number; fullyDelivered:boolean; stationVerified:boolean;
}
export interface CleanupFacts {
 pieces:readonly CleanupObservation[];
 firstAnimalReleaseMs:number|null; wasteAtRelease:number|null;
}
export interface CleanupResult {
 points:Record<RobotSlot,number>; fastBonus:number; wastePenalty:number;
 creditedPieceCodes:string[]; reviewReasons:string[]; animalReleaseAllowed:boolean;
}
export function roundClock(kind:RoundKind){
 return kind==='SKILLS'?{limitMs:240_000,fastMs:60_000}:{limitMs:150_000,fastMs:30_000};
}
export function validElapsed(n:unknown,limitMs:number):n is number{
 return typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=limitMs;
}
/** G01–G04; derived from observed piece IDs, not editable aggregate totals. */
export function scoreCleanup(draw:readonly DrawCleanupPiece[],facts:CleanupFacts,kind:RoundKind):CleanupResult{
 const {limitMs,fastMs}=roundClock(kind);
 if(draw.length!==6||draw.filter(p=>p.kind==='FIRE').length!==3||draw.filter(p=>p.kind==='WASTE').length!==3||new Set(draw.map(p=>p.pieceCode)).size!==6)throw Error('CLEANUP_DRAW_INVALID');
 const allowed=kind==='SKILLS'||kind==='TIE_BREAK'?['SOLO']:['A','B'];
 const known=new Map(draw.map(p=>[p.pieceCode,p.kind])),seen=new Set<string>(),credited:CleanupObservation[]=[];
 const points:Record<RobotSlot,number>={A:0,B:0,SOLO:0};
 if(!Array.isArray(facts.pieces)||facts.pieces.length>6)throw Error('CLEANUP_OBSERVATIONS_INVALID');
 for(const p of facts.pieces as readonly CleanupObservation[]){
  if(!known.has(p.pieceCode)||seen.has(p.pieceCode))throw Error('CLEANUP_PIECE_UNKNOWN_OR_DUPLICATE');
  if(!allowed.includes(p.owner)||!validElapsed(p.releasedAtMs,limitMs)||typeof p.fullyDelivered!=='boolean'||typeof p.stationVerified!=='boolean')throw Error('CLEANUP_OBSERVATION_INVALID');
  seen.add(p.pieceCode);
  if(p.fullyDelivered&&p.stationVerified){credited.push(p);points[p.owner]+=2;}
 }
 // G02: verified later is allowed, use moment the robot released the last piece.
 const fastBonus=credited.length===6&&credited.every(p=>p.releasedAtMs<=fastMs)?25:0;
 const reviewReasons:string[]=[];
 let wastePenalty=0,animalReleaseAllowed=false;
 if(facts.firstAnimalReleaseMs===null){
  if(facts.wasteAtRelease!==null)reviewReasons.push('WASTE_WITHOUT_FIRST_RELEASE');
 }else{
  if(!validElapsed(facts.firstAnimalReleaseMs,limitMs))throw Error('FIRST_RELEASE_INVALID');
  const time=facts.firstAnimalReleaseMs;
  const completed=credited.filter(p=>p.releasedAtMs<=time);
  animalReleaseAllowed=completed.filter(p=>known.get(p.pieceCode)==='FIRE').length===3;
  if(!animalReleaseAllowed)reviewReasons.push('FIRE_NOT_CLEARED_AT_RELEASE');
  const expected=3-completed.filter(p=>known.get(p.pieceCode)==='WASTE').length;
  if(!Number.isSafeInteger(facts.wasteAtRelease)||facts.wasteAtRelease===null||facts.wasteAtRelease<0||facts.wasteAtRelease>3)reviewReasons.push('WASTE_SNAPSHOT_REQUIRED');
  else if(facts.wasteAtRelease!==expected)reviewReasons.push('WASTE_SNAPSHOT_CONFLICT');
  else wastePenalty=3*facts.wasteAtRelease;
 }
 return {points,fastBonus,wastePenalty,creditedPieceCodes:credited.map(p=>p.pieceCode).sort(),reviewReasons,animalReleaseAllowed};
}
