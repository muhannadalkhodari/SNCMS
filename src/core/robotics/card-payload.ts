import {scoreCleanup,type DrawCleanupPiece,type RobotSlot,type RoundKind} from './cleanup.ts';
import {scoreAnimals,type RobotCategory} from './animals.ts';
import {scoreIndividual,type TeamFacts} from './individual.ts';
import {scoreRound,type SharedFacts} from './scoring.ts';
export interface CardPayload {shared:SharedFacts;teams:TeamFacts[]}
function obj(x:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).length!==keys.length||!keys.every(k=>Object.hasOwn(x,k)))throw Error('CARD_SCHEMA_INVALID');
 return x as Record<string,unknown>;
}
function arr(x:unknown,max:number){if(!Array.isArray(x)||x.length>max)throw Error('CARD_SCHEMA_INVALID');return x as unknown[]}
const str=(s:unknown,max=128)=>{if(typeof s!=='string'||s.length<1||s.length>max||!/^[A-Za-z0-9_-]+$/.test(s))throw Error('CARD_SCHEMA_INVALID');return s};
const integer=(x:unknown)=>{if(typeof x!=='number'||!Number.isSafeInteger(x))throw Error('CARD_SCHEMA_INVALID');return x};
const nullableInt=(x:unknown)=>x===null?null:integer(x);
const bool=(x:unknown)=>{if(typeof x!=='boolean')throw Error('CARD_SCHEMA_INVALID');return x};
const nullableBool=(x:unknown)=>x===null?null:bool(x);
function choice<T extends string>(x:unknown,values:readonly T[]):T{if(typeof x!=='string'||!values.includes(x as T))throw Error('CARD_SCHEMA_INVALID');return x as T;}
const slot=(x:unknown)=>choice(x,['A','B','SOLO'] as const);
const byId=<T extends {id:string}>(xs:T[])=>xs.sort((a,b)=>a.id.localeCompare(b.id));
/** Strict allowed-field parsing; stable canonical sets. Timing values stay exact, null differs from zero. */
export function parseCard(value:unknown):CardPayload {
 const v=obj(value,['shared','teams']),s=obj(v.shared,['cleanup','animals','prevention']),c=obj(s.cleanup,['pieces','firstAnimalReleaseMs','wasteAtRelease']),a=obj(s.animals,['observations','brownOnSummit']);
 const pieces=arr(c.pieces,6).map(x=>{const p=obj(x,['pieceCode','owner','releasedAtMs','fullyDelivered','stationVerified']);return{pieceCode:str(p.pieceCode),owner:slot(p.owner),releasedAtMs:integer(p.releasedAtMs),fullyDelivered:bool(p.fullyDelivered),stationVerified:bool(p.stationVerified)}}).sort((p,q)=>p.pieceCode.localeCompare(q.pieceCode));
 const observations=arr(a.observations,100).map(x=>{const p=obj(x,['type','location','placement','count']);return {type:choice(p.type,['AQUATIC','GREEN','DESERT'] as const),location:choice(p.location,['SEA','FOREST','DESERT','RIVER','ISLAND','SUMMIT','OUTSIDE'] as const),placement:choice(p.placement,['TARGET_OVERLAP','INSIDE_NO_OVERLAP','ZERO'] as const),count:integer(p.count)}}).sort((p,q)=>[p.type,p.location,p.placement].join(':').localeCompare([q.type,q.location,q.placement].join(':')));
 const prevention=s.prevention===null?null:(()=>{const p=obj(s.prevention,['owner','releasedAtMs','fullyDelivered','stationVerified']);return {owner:slot(p.owner),releasedAtMs:integer(p.releasedAtMs),fullyDelivered:bool(p.fullyDelivered),stationVerified:bool(p.stationVerified)}})();
 const teams=arr(v.teams,2).map(x=>{const t=obj(x,['slot','return','leftAfterLastReset','waterEvents','crossEvents','resetEvents','collisionEvents']);return {
  slot:slot(t.slot),return:choice(t.return,['FULL','PARTIAL','NONE'] as const),leftAfterLastReset:nullableBool(t.leftAfterLastReset),
  waterEvents:byId(arr(t.waterEvents,1000).map(e=>{const p=obj(e,['id','startedMs','endedMs']);return {id:str(p.id),startedMs:integer(p.startedMs),endedMs:nullableInt(p.endedMs)}})),
  crossEvents:byId(arr(t.crossEvents,1000).map(e=>{const p=obj(e,['id','completedMs','outsideBridge','wholeBaseOppositeBank']);return {id:str(p.id),completedMs:integer(p.completedMs),outsideBridge:bool(p.outsideBridge),wholeBaseOppositeBank:bool(p.wholeBaseOppositeBank)}})),
  resetEvents:byId(arr(t.resetEvents,1000).map(e=>{const p=obj(e,['id','atMs','authorized']);return {id:str(p.id),atMs:integer(p.atMs),authorized:bool(p.authorized)}})),
  collisionEvents:byId(arr(t.collisionEvents,1000).map(e=>{const p=obj(e,['id','atMs','intentional','action']);return {id:str(p.id),atMs:integer(p.atMs),intentional:bool(p.intentional),action:choice(p.action,['NONE','WARNING','STOP'] as const)}}))
 }}).sort((p,q)=>p.slot.localeCompare(q.slot));
 return {shared:{cleanup:{pieces,firstAnimalReleaseMs:nullableInt(c.firstAnimalReleaseMs),wasteAtRelease:nullableInt(c.wasteAtRelease)},animals:{observations,brownOnSummit:nullableBool(a.brownOnSummit)},prevention},teams};
}
export function validateCard(payload:CardPayload,category:RobotCategory,kind:RoundKind,draw:readonly DrawCleanupPiece[],allowed:readonly RobotSlot[]){
 if(payload.teams.length!==allowed.length||new Set(payload.teams.map(t=>t.slot)).size!==allowed.length||!allowed.every(slot=>payload.teams.some(t=>t.slot===slot)))throw Error('CARD_TEAM_SCOPE');
 scoreCleanup(draw,payload.shared.cleanup,kind);scoreAnimals(category,payload.shared.animals);
 for(const t of payload.teams)scoreIndividual(category,kind,t,payload.shared.prevention);
 return allowed.length===2||allowed[0]==='SOLO'?scoreRound(category,kind,draw,payload.shared,payload.teams):null;
}
