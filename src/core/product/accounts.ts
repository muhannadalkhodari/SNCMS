import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {ITERATIONS,passwordDigest,randomHex} from '../auth/crypto.ts';
import {auditInsert} from '../access/audit.ts';
import {activeSeason} from '../season/active.ts';
import {permits} from '../access/policy.ts';
export const assignableSeasonRoles=['REGISTRATION','FINANCE','SCHEDULER','RECEPTION','DELIVERY','APPEALS_DESK','RESULTS','PUBLISHER'] as const;
type Role=typeof assignableSeasonRoles[number];
type Authority='LOCAL'|'CLOUD';
const isRole=(role:string):role is Role=>(assignableSeasonRoles as readonly string[]).includes(role);
function managerGuard(p:Principal,s:{id:string;epoch_id:string|null},authority:Authority,at:string){
 const id=crypto.randomUUID();
 return {start:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM role_assignment r JOIN user_account u ON u.id=r.user_id JOIN session ss ON ss.user_id=u.id AND ss.id=? JOIN season se ON se.id=r.season_id AND se.status='ACTIVE' JOIN authority_epoch e ON e.season_id=se.id WHERE r.user_id=? AND se.id=? AND r.category_id IS NULL AND r.task_id IS NULL AND r.role_code='SEASON_ADMIN' AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND u.state='ACTIVE' AND ss.revoked_at IS NULL AND ss.expires_at>? AND e.id=? AND e.authority=? AND e.state='ACTIVE') THEN 1 ELSE 0 END`,id,p.sessionId,p.userId,s.id,at,at,s.epoch_id,authority),end:stmt('DELETE FROM write_guard WHERE id=?',id)}
}
export async function createStaffAccount(db:Database,p:Principal,input:{login:string;name:string;password:string;kind:'STAFF'|'JUDGE'|'VOLUNTEER';role:string|null;categoryId:string|null},authority:Authority,now=new Date()){
 const s=await activeSeason(db);if(!await permits(db,p,'season.configure',{seasonId:s.id},now)||s.authority!==authority||!s.epoch_id)throw Error('NOT_FOUND');
 const login=input.login.trim().toLowerCase(),name=input.name.trim();
 if(!/^[a-z0-9._-]{3,64}$/.test(login)||!name||name.length>100||/[\u0000-\u001f\u007f]/.test(name)||input.password.length<12||input.password.length>256||!['STAFF','JUDGE','VOLUNTEER'].includes(input.kind)||input.role!==null&&(!isRole(input.role)||input.kind!=='STAFF')||input.role===null&&input.categoryId!==null)throw Error('INVALID_ACCOUNT');
 if(input.categoryId&&!(await db.query(stmt('SELECT id FROM category WHERE id=? AND season_id=?',input.categoryId,s.id))).length)throw Error('INVALID_CATEGORY');
 const at=now.toISOString(),id=crypto.randomUUID(),salt=randomHex(16),digest=await passwordDigest(input.password,salt),g=managerGuard(p,s,authority,at);
 await db.batch([g.start,stmt('INSERT INTO user_account(id,login,password_salt,password_hash,password_iterations,state,created_at) VALUES(?,?,?,?,?,?,?)',id,login,salt,digest,ITERATIONS,'ACTIVE',at),stmt('INSERT INTO staff_profile VALUES(?,?,?,?,?)',s.id,id,name,input.kind,at),
 ...(input.role?[stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)',crypto.randomUUID(),id,input.role,s.id,input.categoryId,'ACTIVE',at,p.userId)]:[]),
 await auditInsert({seasonId:s.id,epochId:s.epoch_id,actorId:p.userId,action:'STAFF_ACCOUNT_CREATE',targetKind:'USER_ACCOUNT',targetId:id,priorRevision:0,newRevision:1,reasonCode:'MANAGER_CREATED',at}),g.end]);
 return {id,login,name,kind:input.kind};
}
export async function changeStaffRole(db:Database,p:Principal,userId:string,input:{action:'GRANT'|'REVOKE';role:string;categoryId:string|null},authority:Authority,now=new Date()){
 const s=await activeSeason(db);if(!await permits(db,p,'season.configure',{seasonId:s.id},now)||s.authority!==authority||!s.epoch_id||userId===p.userId)throw Error('NOT_FOUND');
 if(!isRole(input.role)||!['GRANT','REVOKE'].includes(input.action))throw Error('ROLE_NOT_ALLOWED');
 if(input.categoryId&&!(await db.query(stmt('SELECT id FROM category WHERE id=? AND season_id=?',input.categoryId,s.id))).length)throw Error('INVALID_CATEGORY');
 const exists=(await db.query(stmt("SELECT u.id FROM user_account u JOIN staff_profile sp ON sp.user_id=u.id AND sp.season_id=? AND sp.kind='STAFF' WHERE u.id=? AND u.state='ACTIVE'",s.id,userId)))[0];
 if(!exists)throw Error('NOT_FOUND');
 const at=now.toISOString(),g=managerGuard(p,s,authority,at),guard=crypto.randomUUID();
 const find="SELECT id FROM role_assignment WHERE user_id=? AND season_id=? AND role_code=? AND category_id IS ? AND task_id IS NULL AND state='ACTIVE'";
 const values=[userId,s.id,input.role,input.categoryId] as const;
 await db.batch([g.start,stmt('INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN '+(input.action==='GRANT'?'NOT EXISTS':'EXISTS')+'('+find+') THEN 1 ELSE 0 END',guard,...values),
 input.action==='GRANT'?stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)',crypto.randomUUID(),userId,input.role,s.id,input.categoryId,'ACTIVE',at,p.userId):stmt("UPDATE role_assignment SET state='REVOKED' WHERE id IN ("+find+")",...values),
 await auditInsert({seasonId:s.id,epochId:s.epoch_id,actorId:p.userId,action:'STAFF_ROLE_'+input.action,targetKind:'USER_ACCOUNT',targetId:userId,priorRevision:null,newRevision:null,reasonCode:'MANAGER_ROLE_CHANGE',at}),stmt('DELETE FROM write_guard WHERE id=?',guard),g.end]);
 return {status:input.action==='GRANT'?'GRANTED':'REVOKED'};
}
