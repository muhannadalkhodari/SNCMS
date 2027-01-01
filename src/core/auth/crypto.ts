const encoder = new TextEncoder();
export const ITERATIONS = 600_000;
export function hex(bytes: Uint8Array){return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')}
export function randomHex(n:number){return hex(crypto.getRandomValues(new Uint8Array(n)))}
export async function sha256(value:string){return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))))}
function unhex(s:string){
  if(!/^(?:[0-9a-f]{2})+$/.test(s)) throw new Error('INVALID_HEX');
  return Uint8Array.from(s.match(/../g)!,v=>parseInt(v,16));
}
export async function passwordDigest(password:string,salt:string,iterations=ITERATIONS){
  if(!Number.isSafeInteger(iterations)||iterations<ITERATIONS||iterations>2_000_000)throw new Error('UNSAFE_PASSWORD_PARAMS');
  const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  const raw=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:unhex(salt),iterations},key,256);
  return hex(new Uint8Array(raw));
}
export function equalDigest(a:string,b:string){
  if(!/^[0-9a-f]{64}$/.test(a)||!/^[0-9a-f]{64}$/.test(b))return false;
  let d=0;for(let i=0;i<64;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);
  return d===0;
}
