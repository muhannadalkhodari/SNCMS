import {type OfflineRecord,type OfflineVault} from './vault.ts';
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const raw=(s:string)=>{if(!/^(?:[0-9a-f]{2})+$/.test(s))throw Error('USB_FORMAT');return Uint8Array.from(s.match(/../g)!,x=>parseInt(x,16))};
const hash=async(s:string)=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s))));
const aad=enc.encode('SNCMS-USB-PENDING-V1');
async function key(pass:string,salt:string){if(pass.length<12||pass.length>256)throw Error('USB_PASSPHRASE');const k=await crypto.subtle.importKey('raw',enc.encode(pass),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',salt:raw(salt),iterations:450000,hash:'SHA-256'},k,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])}
interface Bundle{version:1;salt:string;iv:string;cipher:string;digest:string}
export async function exportUsb(vault:OfflineVault,passphrase:string){
 const rows=(await vault.list()).filter(r=>r.state==='PENDING_ACK'||r.state==='CONFLICT');if(!rows.length)throw Error('USB_NO_PENDING');
 const plain=enc.encode(JSON.stringify({ownerId:vault.ownerId,rows}));if(plain.length>16*1024*1024)throw Error('USB_SIZE');
 const salt=hex(crypto.getRandomValues(new Uint8Array(16))),iv=crypto.getRandomValues(new Uint8Array(12)),cipher=hex(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},await key(passphrase,salt),plain))),body={version:1 as const,salt,iv:hex(iv),cipher};
 return JSON.stringify({...body,digest:await hash(JSON.stringify(body))} satisfies Bundle);
}
export async function importUsb(vault:OfflineVault,text:string,passphrase:string){
 if(!vault.unlocked||!vault.ownerId||text.length>34*1024*1024)throw Error('USB_SCOPE');
 let b:Bundle;try{b=JSON.parse(text)}catch{throw Error('USB_FORMAT')}
 if(b.version!==1||b.salt.length!==32||b.iv.length!==24||b.digest!==await hash(JSON.stringify({version:b.version,salt:b.salt,iv:b.iv,cipher:b.cipher})))throw Error('USB_INTEGRITY');
 let data:{ownerId:string;rows:OfflineRecord[]};try{data=JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:raw(b.iv),additionalData:aad},await key(passphrase,b.salt),raw(b.cipher))))}catch{throw Error('USB_AUTHENTICATION')}
 if(data.ownerId!==vault.ownerId||!Array.isArray(data.rows)||data.rows.length>500||data.rows.some(r=>r.ownerId!==vault.ownerId||!['PENDING_ACK','CONFLICT'].includes(r.state)))throw Error('USB_OWNER_SCOPE');
 let imported=0,replayed=0;const conflicts:string[]=[];
 for(const row of data.rows){const old=await vault.get(row.kind,row.taskId);if(old){if(JSON.stringify(old.command)===JSON.stringify(row.command)){replayed++;continue;}conflicts.push(row.taskId);continue;}await vault.put(row);imported++;}
 return {imported,replayed,conflicts}; // No send, no server ACK implied.
}
