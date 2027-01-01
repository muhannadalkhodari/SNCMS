import { hex } from '../auth/crypto.ts';
const encoder=new TextEncoder();
export interface ImportKeys { hmac:CryptoKey; encryption:CryptoKey }
export async function deriveImportKeys(master:Uint8Array):Promise<ImportKeys>{
  if(master.byteLength!==32)throw Error('INVALID_IMPORT_KEY_LENGTH');
  const root=await crypto.subtle.importKey('raw',new Uint8Array(master),'HKDF',false,['deriveKey']);
  const params=(context:string)=>({name:'HKDF',hash:'SHA-256',salt:encoder.encode('SNCMS-registration-v1'),info:encoder.encode(context)});
  return {
    hmac:await crypto.subtle.deriveKey(params('identity'),root,{name:'HMAC',hash:'SHA-256',length:256},false,['sign']),
    encryption:await crypto.subtle.deriveKey(params('payload'),root,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
  };
}
export async function keyedDigest(keys:ImportKeys,domain:string,value:unknown){
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC',keys.hmac,encoder.encode(JSON.stringify([domain,value])))));
}
export async function encryptPayload(keys:ImportKeys,aad:string,data:unknown){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const payload=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(aad)},keys.encryption,encoder.encode(JSON.stringify(data))));
  return JSON.stringify({v:1,iv:hex(iv),ciphertext:hex(payload)});
}
/** Trusted review code only. The caller must enforce role, scope and retention before decrypting. */
export async function decryptPayload(keys:ImportKeys,aad:string,envelope:string):Promise<unknown>{
  const parsed=JSON.parse(envelope) as {v?:number;iv?:string;ciphertext?:string};
  const unhex=(s:string)=>{if(!/^(?:[a-f0-9]{2})+$/.test(s))throw Error('INVALID_ENVELOPE');return Uint8Array.from(s.match(/../g)!,v=>parseInt(v,16))};
  if(parsed.v!==1||!parsed.iv||parsed.iv.length!==24||!parsed.ciphertext)throw Error('INVALID_ENVELOPE');
  const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(parsed.iv),additionalData:encoder.encode(aad)},keys.encryption,unhex(parsed.ciphertext));
  return JSON.parse(new TextDecoder().decode(data)) as unknown;
}
