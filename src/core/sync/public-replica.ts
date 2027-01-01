import {stmt,type Database} from '../db/port.ts';
import {hex,sha256} from '../auth/crypto.ts';
import {publicProjection,type PublicProjection} from '../results/publication.ts';
const enc=new TextEncoder();
const clean=(s:string)=>/^[A-Za-z0-9_-]{1,80}$/.test(s);
const bytes=(s:string)=>{if(!/^[0-9a-f]{128}$/.test(s))throw Error('REPLICA_SIGNATURE');return Uint8Array.from(s.match(/../g)!,v=>parseInt(v,16))};
export interface PublicPacket{version:1;seasonKey:string;categoryKey:string;sourceEpochNo:number;revision:number;digest:string;updatedAt:string;projection:PublicProjection;syntheticOnly:true}
export interface SignedPublicPacket{packet:PublicPacket;signature:string}
const wire=(p:PublicPacket)=>enc.encode(JSON.stringify(p));
export async function signPublicPacket(db:Database,seasonKey:string,categoryKey:string,key:CryptoKey):Promise<SignedPublicPacket>{
 if(!clean(seasonKey)||!clean(categoryKey))throw Error('PUBLIC_SCOPE');
 const r=(await db.query<{revision:number;epoch_no:number;staged_at:string;release_digest:string;projection_json:string}>(stmt('SELECT n.revision,e.epoch_no,p.staged_at,p.release_digest,p.projection_json FROM result_publication p JOIN result_snapshot n ON n.id=p.snapshot_id JOIN authority_epoch e ON e.id=n.epoch_id JOIN result_approval a ON a.id=p.approval_id AND a.snapshot_id=n.id JOIN result_closure c ON c.approval_id=a.id WHERE n.season_id=? AND n.category_id=? AND p.synthetic_only=1 ORDER BY n.revision DESC LIMIT 1',seasonKey,categoryKey)))[0];
 if(!r)throw Error('NOT_RELEASED');const projection=publicProjection(JSON.parse(r.projection_json));if(await sha256(JSON.stringify(projection))!==r.release_digest)throw Error('PUBLICATION_INTEGRITY');
 const packet:PublicPacket={version:1,seasonKey,categoryKey,sourceEpochNo:r.epoch_no,revision:r.revision,digest:r.release_digest,updatedAt:r.staged_at,projection,syntheticOnly:true};
 return {packet,signature:hex(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,wire(packet))))};
}
type Replica={id:string;revision:number;source_epoch_no:number;release_digest:string;projection_json:string;updated_at:string};
async function latest(db:Database,s:string,c:string){return (await db.query<Replica>(stmt('SELECT * FROM public_replica WHERE season_key=? AND category_key=? ORDER BY revision DESC LIMIT 1',s,c)))[0]??null}
export async function importPublicPacket(db:Database,envelope:SignedPublicPacket,sourcePublicKey:CryptoKey,now=new Date()){
 const p=envelope.packet;if(!p||p.version!==1||!clean(p.seasonKey)||!clean(p.categoryKey)||!Number.isSafeInteger(p.revision)||p.revision<1||!Number.isSafeInteger(p.sourceEpochNo)||p.sourceEpochNo<1||!Number.isFinite(Date.parse(p.updatedAt))||p.syntheticOnly!==true||Object.keys(p).length!==9||!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},sourcePublicKey,bytes(envelope.signature),wire(p)))throw Error('REPLICA_SIGNATURE');
 const cleaned=publicProjection(p.projection);if(JSON.stringify(cleaned)!==JSON.stringify(p.projection)||await sha256(JSON.stringify(cleaned))!==p.digest)throw Error('PUBLICATION_INTEGRITY');
 const old=await latest(db,p.seasonKey,p.categoryKey);
 if(old?.revision===p.revision){if(old.release_digest!==p.digest||old.source_epoch_no!==p.sourceEpochNo||old.updated_at!==p.updatedAt)throw Error('REPLICA_CONFLICT');return {id:old.id,replayed:true}}
 if(old&&(old.revision>p.revision||old.source_epoch_no>p.sourceEpochNo))throw Error('REPLICA_STALE');
 const id=crypto.randomUUID(),g=crypto.randomUUID();
 await db.batch([stmt('INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN COALESCE((SELECT MAX(revision) FROM public_replica WHERE season_key=? AND category_key=?),0)=? THEN 1 ELSE 0 END',g,p.seasonKey,p.categoryKey,old?.revision??0),
 stmt('INSERT INTO public_replica VALUES(?,?,?,?,?,?,?,?,?)',id,p.seasonKey,p.categoryKey,p.sourceEpochNo,p.revision,p.digest,JSON.stringify(cleaned),p.updatedAt,now.toISOString()),stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,replayed:false};
}
type View={revision:number;updatedAt:string;projection:PublicProjection;syntheticOnly:true};
const replicaCache=new WeakMap<Database,Map<string,{id:string;digest:string;view:View}>>();
export async function readReplica(db:Database,seasonKey:string,categoryKey:string){
 const r=(await db.query<{id:string;revision:number;updated_at:string;release_digest:string}>(stmt('SELECT id,revision,updated_at,release_digest FROM public_replica WHERE season_key=? AND category_key=? ORDER BY revision DESC LIMIT 1',seasonKey,categoryKey)))[0];if(!r)return null;
 const key=JSON.stringify([seasonKey,categoryKey]);let cache=replicaCache.get(db);if(!cache){cache=new Map();replicaCache.set(db,cache)}
 const found=cache.get(key);if(found?.id===r.id&&found.digest===r.release_digest)return found.view;
 const row=(await db.query<{projection_json:string}>(stmt('SELECT projection_json FROM public_replica WHERE id=?',r.id)))[0];if(!row)throw Error('PUBLICATION_INTEGRITY');
 const projection=publicProjection(JSON.parse(row.projection_json));if(await sha256(JSON.stringify(projection))!==r.release_digest)throw Error('PUBLICATION_INTEGRITY');
 const view:View={revision:r.revision,updatedAt:r.updated_at,projection,syntheticOnly:true};if(cache.size>=100)cache.delete(cache.keys().next().value!);cache.set(key,{id:r.id,digest:r.release_digest,view});return view;
}
