import { stmt, type Database } from '../db/port.ts';
import { ITERATIONS, equalDigest, passwordDigest, randomHex, sha256 } from './crypto.ts';
const sessionDurationMs=8*60*60*1000;
const windowMs=15*60*1000;
const maxAttempts=8;
function loginName(input:string){const name=input.trim().toLowerCase();return /^[a-z0-9._-]{3,64}$/.test(name)?name:null}
function passwordValid(p:string){return p.length>=12&&p.length<=256}
type UserRow={id:string;login:string;password_salt:string;password_hash:string;password_iterations:number;state:string};
export type Principal={userId:string;login:string;sessionId:string;expiresAt:string};
export type LoginResult={kind:'ok';token:string;principal:Principal}|{kind:'invalid'|'throttled'};
/** Trusted bootstrap/maintenance only. No publicly reachable account creation. */
export async function provisionUser(db:Database,login:string,password:string,now=new Date()){
  const normalized=loginName(login);
  if(!normalized||!passwordValid(password))throw new Error('INVALID_ACCOUNT_INPUT');
  const id=crypto.randomUUID(),salt=randomHex(16),digest=await passwordDigest(password,salt);
  await db.batch([stmt('INSERT INTO user_account(id,login,password_salt,password_hash,password_iterations,state,created_at) VALUES(?,?,?,?,?,?,?)',id,normalized,salt,digest,ITERATIONS,'ACTIVE',now.toISOString())]);
  return id;
}
export class AuthService {
  private readonly db:Database;
  private readonly clock:()=>Date;
  constructor(db:Database,clock:()=>Date=()=>new Date()){this.db=db;this.clock=clock;}
  async login(input:string,password:string):Promise<LoginResult>{
    const login=loginName(input);
    if(!login||!passwordValid(password))return {kind:'invalid'};
    const now=this.clock(),ms=now.getTime(),at=now.toISOString();
    const loginKey=await sha256(login),cutoff=ms-windowMs;
    // Atomically increment before password work; repeated attempts across service instances share a gate.
    await this.db.batch([stmt(`INSERT INTO login_throttle(login_key,window_start,attempts) VALUES(?,?,1)
      ON CONFLICT(login_key) DO UPDATE SET
        attempts=CASE WHEN login_throttle.window_start<=? THEN 1 ELSE MIN(login_throttle.attempts+1,?) END,
        window_start=CASE WHEN login_throttle.window_start<=? THEN excluded.window_start ELSE login_throttle.window_start END`,loginKey,ms,cutoff,maxAttempts+1,cutoff)]);
    const gate=(await this.db.query<{attempts:number}>(stmt('SELECT attempts FROM login_throttle WHERE login_key=?',loginKey)))[0];
    if(!gate||gate.attempts>maxAttempts)return {kind:'throttled'};
    const user=(await this.db.query<UserRow>(stmt('SELECT id,login,password_salt,password_hash,password_iterations,state FROM user_account WHERE login=?',login)))[0];
    // Unknown accounts execute the same KDF; dummy data does not authenticate.
    const digest=await passwordDigest(password,user?.password_salt??'00'.repeat(16),user?.password_iterations??ITERATIONS);
    if(!user||user.state!=='ACTIVE'||!equalDigest(digest,user.password_hash))return {kind:'invalid'};
    const token=randomHex(32),tokenHash=await sha256(token),sessionId=crypto.randomUUID(),expiresAt=new Date(ms+sessionDurationMs).toISOString();
    // Only active accounts are permitted to create a session even during concurrent revocation.
    await this.db.batch([stmt('INSERT INTO session(id,user_id,token_hash,created_at,expires_at) SELECT ?,id,?,?,? FROM user_account WHERE id=? AND state=?',sessionId,tokenHash,at,expiresAt,user.id,'ACTIVE')]);
    const principal=await this.authenticate(token);
    if(!principal)return {kind:'invalid'};
    return {kind:'ok',token,principal};
  }
  async authenticate(token:string):Promise<Principal|null>{
    if(!/^[0-9a-f]{64}$/.test(token))return null;
    const rows=await this.db.query<{user_id:string;login:string;id:string;expires_at:string}>(stmt(`SELECT s.user_id,u.login,s.id,s.expires_at FROM session s JOIN user_account u ON u.id=s.user_id
      WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE'`,await sha256(token),this.clock().toISOString()));
    const r=rows[0];return r?{userId:r.user_id,login:r.login,sessionId:r.id,expiresAt:r.expires_at}:null;
  }
  async ownTasks(principal:Principal,seasonId:string){
    const {listOwnTasks}=await import('../access/policy.ts');
    return listOwnTasks(this.db,principal,seasonId);
  }
  async ownTask(principal:Principal,id:string){
    const {visibleTask}=await import('../access/policy.ts');
    return visibleTask(this.db,principal,id);
  }
  async revoke(token:string){
    if(!/^[0-9a-f]{64}$/.test(token))return;
    await this.db.batch([stmt('UPDATE session SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL',this.clock().toISOString(),await sha256(token))]);
  }
}
