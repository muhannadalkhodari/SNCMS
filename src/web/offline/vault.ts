export type OfflineKind='ROBOTICS'|'EVALUATION';
export type OfflineState='DRAFT'|'PENDING_ACK'|'CONFLICT'|'ACKED';
export interface OfflineRecord {kind:OfflineKind;taskId:string;ownerId:string;epochId:string;context:unknown;draft:unknown;command:unknown|null;state:OfflineState;updatedAt:string;ack?:{revision:number;receiptId:string;replayed:boolean};conflictCode?:string}
type Sealed={iv:string;cipher:string};
type Meta={id:string;salt:string;check:Sealed};
export interface VaultStorage{get(key:string):Promise<unknown>;put(key:string,value:unknown):Promise<void>;keys():Promise<string[]>;compareAndPut?(key:string,expected:unknown,value:unknown):Promise<boolean>}
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const raw=(s:string)=>{if(!/^(?:[0-9a-f]{2})+$/.test(s))throw Error('BAD_VAULT');return Uint8Array.from(s.match(/../g)!,v=>parseInt(v,16))};
const id=(s:string)=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(s);
async function derive(passphrase:string,salt:string){if(passphrase.length<12||passphrase.length>256)throw Error('PASSPHRASE_LENGTH');const material=await crypto.subtle.importKey('raw',enc.encode(passphrase),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',salt:raw(salt),iterations:450000,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])}
async function seal(key:CryptoKey,slot:string,value:unknown):Promise<Sealed>{const data=enc.encode(JSON.stringify(value));if(data.length>256000)throw Error('OFFLINE_RECORD_TOO_LARGE');const iv=crypto.getRandomValues(new Uint8Array(12)),cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(slot)},key,data));return {iv:hex(iv),cipher:hex(cipher)}}
async function unseal(key:CryptoKey,slot:string,value:Sealed){try{return JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:raw(value.iv),additionalData:enc.encode(slot)},key,raw(value.cipher)))) as unknown}catch{throw Error('VAULT_LOCKED_OR_TAMPERED')}}
function validate(r:OfflineRecord,owner:string){if(!r||!['ROBOTICS','EVALUATION'].includes(r.kind)||!id(r.taskId)||!id(r.epochId)||r.ownerId!==owner||!['DRAFT','PENDING_ACK','CONFLICT','ACKED'].includes(r.state)||!Number.isFinite(Date.parse(r.updatedAt))||((r.state==='PENDING_ACK'||r.state==='CONFLICT')&&!r.command))throw Error('OFFLINE_RECORD_SCOPE');return r}
export class OfflineVault{
 private key:CryptoKey|null=null;private meta:Meta|null=null;private owner:string|null=null;
 private storage:VaultStorage;constructor(storage:VaultStorage){this.storage=storage}
 get unlocked(){return this.key!==null}
 get ownerId(){return this.owner}
 async unlock(passphrase:string,ownerId?:string){
  if(ownerId!==undefined&&!id(ownerId))throw Error('OWNER_REQUIRED');
  this.lock();const existing=await this.storage.get('meta') as Meta|undefined;
  if(existing){const key=await derive(passphrase,existing.salt),check=await unseal(key,'meta:'+existing.id,existing.check) as {ownerId:string;marker:string};if(!id(check.ownerId)||check.marker!=='SNCMS_OFFLINE_V1'||ownerId&&ownerId!==check.ownerId)throw Error('OWNER_SCOPE');this.key=key;this.owner=check.ownerId;this.meta=existing;return;}
  if(!ownerId)throw Error('ONLINE_OWNER_REQUIRED');const salt=hex(crypto.getRandomValues(new Uint8Array(16))),vaultId=crypto.randomUUID(),key=await derive(passphrase,salt),meta={id:vaultId,salt,check:await seal(key,'meta:'+vaultId,{ownerId,marker:'SNCMS_OFFLINE_V1'})};await this.storage.put('meta',meta);this.meta=meta;this.key=key;this.owner=ownerId;
 }
 lock(){this.key=null;this.owner=null;this.meta=null}
 private async slot(kind:OfflineKind,taskId:string){if(!this.meta||!this.key||!this.owner)throw Error('VAULT_LOCKED');return 'r:'+hex(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(this.meta.id+':'+kind+':'+taskId))))}
 async put(record:OfflineRecord){if(!this.key||!this.owner)throw Error('VAULT_LOCKED');validate(record,this.owner);const slot=await this.slot(record.kind,record.taskId);const prior=await this.storage.get(slot) as Sealed|undefined;if(prior){const p=validate(await unseal(this.key,slot,prior) as OfflineRecord,this.owner);if(['PENDING_ACK','CONFLICT'].includes(p.state)&&(record.state==='DRAFT'||['PENDING_ACK','CONFLICT'].includes(record.state)&&JSON.stringify(p.command)!==JSON.stringify(record.command)))throw Error('PENDING_COMMAND_PROTECTED')}
  const sealed=await seal(this.key,slot,record);if(this.storage.compareAndPut){if(!await this.storage.compareAndPut(slot,prior,sealed))throw Error('VAULT_CONCURRENT_WRITE')}else await this.storage.put(slot,sealed);}
 async get(kind:OfflineKind,taskId:string){if(!this.key||!this.owner)throw Error('VAULT_LOCKED');const slot=await this.slot(kind,taskId),value=await this.storage.get(slot) as Sealed|undefined;return value?validate(await unseal(this.key,slot,value) as OfflineRecord,this.owner):null}
 async list(){if(!this.key||!this.owner)throw Error('VAULT_LOCKED');const result:OfflineRecord[]=[];for(const slot of await this.storage.keys()){if(!slot.startsWith('r:'))continue;const value=await this.storage.get(slot) as Sealed;result.push(validate(await unseal(this.key,slot,value) as OfflineRecord,this.owner));}return result.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))}
}
export function indexedStorage():VaultStorage{
 let dbPromise:Promise<IDBDatabase>|null=null;
 function open(){if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{const req=indexedDB.open('sncms-offline-v1',1);req.onupgradeneeded=()=>req.result.createObjectStore('vault');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});return dbPromise}
 async function operation<T>(mode:IDBTransactionMode,fn:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T>{const db=await open();return new Promise((resolve,reject)=>{const tx=db.transaction('vault',mode),req=fn(tx.objectStore('vault'));let result:T;req.onsuccess=()=>{result=req.result};tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('VAULT_ABORT'))})}
 async function compareAndPut(key:string,expected:unknown,value:unknown){const db=await open();return new Promise<boolean>((resolve,reject)=>{let changed=false;const tx=db.transaction('vault','readwrite'),s=tx.objectStore('vault'),r=s.get(key);r.onsuccess=()=>{if(JSON.stringify(r.result)===JSON.stringify(expected)){s.put(value,key);changed=true}};tx.oncomplete=()=>resolve(changed);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('VAULT_ABORT'))})}
 return {compareAndPut,get:key=>operation('readonly',s=>s.get(key)),put:async(key,value)=>{await operation('readwrite',s=>s.put(value,key))},keys:async()=>((await operation('readonly',s=>s.getAllKeys())).filter(k=>typeof k==='string') as string[])};
}
export const deviceVault=new OfflineVault(indexedStorage());
