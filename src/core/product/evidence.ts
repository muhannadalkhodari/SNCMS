import type { Principal } from '../auth/service.ts';
import {hex} from '../auth/crypto.ts';
import {stmt,type Database} from '../db/port.ts';
import {permits,type Capability} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';
import {encryptPayload,decryptPayload,type ImportKeys} from '../registration/crypto.ts';
import {auditInsert} from '../access/audit.ts';
export type Purpose='ROSTER'|'CONSENT'|'RECEIPT'|'DELIVERY'|'APPEAL'|'APPEAL_DECISION';
const caps:Record<Purpose,{write:Capability;read:Capability[];role:string[]}>={
 ROSTER:{write:'registration.review',read:['registration.read','registration.review'],role:['SEASON_ADMIN']},
 CONSENT:{write:'registration.write',read:['registration.read','registration.review'],role:['REGISTRATION']},
 RECEIPT:{write:'finance.review',read:['finance.review','finance.status'],role:['FINANCE','SEASON_ADMIN']},
 DELIVERY:{write:'submission.write',read:['submission.read','submission.review'],role:['DELIVERY']},
 APPEAL:{write:'appeal.write',read:['appeal.read','appeal.review'],role:['APPEALS_DESK']},
 APPEAL_DECISION:{write:'appeal.review',read:['appeal.read','appeal.review'],role:['SEASON_ADMIN']}
};
export const evidenceLimit=256_000;
export function isPurpose(p:string):p is Purpose{return Object.hasOwn(caps,p)}
export async function evidenceScope(db:Database,teamId:string){
 const season=await activeSeason(db),team=(await db.query<{id:string;category_id:string}>(stmt('SELECT id,category_id FROM team WHERE id=? AND season_id=?',teamId,season.id)))[0];
 if(!team)throw Error('NOT_FOUND');
 return {season,team,scope:{seasonId:season.id,categoryId:team.category_id}};
}
async function sha(bytes:Uint8Array){return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))))}
export async function assertEvidence(db:Database,teamId:string,purpose:Purpose,fileId:string){
 const {season}=await evidenceScope(db,teamId);
 const f=(await db.query(stmt("SELECT p.file_id FROM private_product_evidence p JOIN file_ref f ON f.id=p.file_id AND f.season_id=p.season_id WHERE p.file_id=? AND p.team_id=? AND p.season_id=? AND p.purpose=? AND f.mime='application/pdf' AND f.classification='PRIVATE'",fileId,teamId,season.id,purpose)))[0];if(!f)throw Error('EVIDENCE_REQUIRED');
}
export async function saveEvidence(db:Database,keys:ImportKeys,p:Principal,teamId:string,purpose:Purpose,bytes:Uint8Array,authority:'LOCAL'|'CLOUD',now=new Date()){
 const {season,team,scope}=await evidenceScope(db,teamId);
 if(!season.epoch_id||season.authority!==authority||!isPurpose(purpose)||!await permits(db,p,caps[purpose].write,scope,now))throw Error('NOT_FOUND');
 const start=new TextDecoder().decode(bytes.slice(0,8)),end=new TextDecoder().decode(bytes.slice(-1024));
 if(bytes.length<20||bytes.length>evidenceLimit||!/^%PDF-\d\.\d/.test(start)||!end.includes('%%EOF'))throw Error('INVALID_PDF');
 const id=crypto.randomUUID(),at=now.toISOString(),checksum=await sha(bytes),encrypted=await encryptPayload(keys,[season.id,teamId,id,purpose].join(':'),hex(bytes)),g=crypto.randomUUID(),roles=caps[purpose].role;
 await db.batch([
 stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM team t JOIN authority_epoch e ON e.season_id=t.season_id JOIN role_assignment r ON r.season_id=t.season_id JOIN session s ON s.user_id=r.user_id AND s.id=? JOIN user_account u ON u.id=r.user_id WHERE t.id=? AND t.season_id=? AND t.category_id=? AND e.id=? AND e.state='ACTIVE' AND e.authority=? AND r.user_id=? AND r.role_code IN(${roles.map(()=>'?').join(',')}) AND r.task_id IS NULL AND (r.category_id IS NULL OR r.category_id=t.category_id) AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE') THEN 1 ELSE 0 END`,g,p.sessionId,teamId,season.id,team.category_id,season.epoch_id,authority,p.userId,...roles,at,at),
 stmt("INSERT INTO file_ref(id,season_id,private_locator,checksum,mime,byte_size,classification,created_at) VALUES(?,?,?,?,?,?, 'PRIVATE',?)",id,season.id,id,checksum,'application/pdf',bytes.length,at),
 stmt('INSERT INTO private_product_evidence VALUES(?,?,?,?,?,?,?)',id,season.id,teamId,purpose,encrypted,p.userId,at),
 await auditInsert({seasonId:season.id,epochId:season.epoch_id,actorId:p.userId,action:'PRIVATE_EVIDENCE_ADDED',targetKind:'FILE',targetId:id,priorRevision:null,newRevision:1,reasonCode:purpose,at}),stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,checksum,byteSize:bytes.length};
}
export async function listEvidence(db:Database,p:Principal,teamId:string,purpose:Purpose){
 const {season,scope}=await evidenceScope(db,teamId);
 if(!isPurpose(purpose)||!(await Promise.all(caps[purpose].read.map(c=>permits(db,p,c,scope)))).some(Boolean))throw Error('NOT_FOUND');
 return db.query(stmt('SELECT f.id,f.checksum,f.byte_size,f.created_at FROM private_product_evidence p JOIN file_ref f ON f.id=p.file_id WHERE p.team_id=? AND p.season_id=? AND p.purpose=? ORDER BY f.created_at DESC LIMIT 30',teamId,season.id,purpose));
}
export async function readEvidence(db:Database,keys:ImportKeys,p:Principal,id:string){
 const season=await activeSeason(db),f=(await db.query<{team_id:string;purpose:Purpose;encrypted_pdf:string;checksum:string;byte_size:number;category_id:string}>(stmt("SELECT p.team_id,p.purpose,p.encrypted_pdf,f.checksum,f.byte_size,t.category_id FROM private_product_evidence p JOIN file_ref f ON f.id=p.file_id JOIN team t ON t.id=p.team_id WHERE p.file_id=? AND p.season_id=? AND f.classification='PRIVATE'",id,season.id)))[0];
 if(!f||!isPurpose(f.purpose)||!(await Promise.all(caps[f.purpose].read.map(c=>permits(db,p,c,{seasonId:season.id,categoryId:f.category_id})))).some(Boolean))throw Error('NOT_FOUND');
 return decodeEvidence(keys,season.id,id,f);
}
async function decodeEvidence(keys:ImportKeys,seasonId:string,id:string,f:{team_id:string;purpose:Purpose;encrypted_pdf:string;byte_size:number;checksum:string}){
 const raw=await decryptPayload(keys,[seasonId,f.team_id,id,f.purpose].join(':'),f.encrypted_pdf);
 if(typeof raw!=='string'||raw.length!==2*f.byte_size||!/^[0-9a-f]+$/.test(raw))throw Error('EVIDENCE_CORRUPT');
 const bytes=Uint8Array.from(raw.match(/../g)!,x=>parseInt(x,16));if(await sha(bytes)!==f.checksum)throw Error('EVIDENCE_CORRUPT');return bytes;
}

export async function readEvaluationEvidence(db:Database,keys:ImportKeys,p:Principal,taskId:string,authority:'LOCAL'|'CLOUD'){
 const {evaluationFileScope}=await import('../evaluation/cards.ts');
 const scope=await evaluationFileScope(db,p,taskId,authority),season=await activeSeason(db);
 if(season.id!==scope.seasonId||season.authority!==authority)throw Error('NOT_FOUND');
 const f=(await db.query<{team_id:string;purpose:Purpose;encrypted_pdf:string;checksum:string;byte_size:number}>(stmt("SELECT p.team_id,p.purpose,p.encrypted_pdf,f.checksum,f.byte_size FROM private_product_evidence p JOIN file_ref f ON f.id=p.file_id AND f.season_id=p.season_id WHERE p.file_id=? AND p.team_id=? AND p.season_id=? AND p.purpose='DELIVERY' AND f.mime='application/pdf' AND f.classification='PRIVATE'",scope.fileId,scope.teamId,scope.seasonId)))[0];
 if(!f)throw Error('NOT_FOUND');
 return decodeEvidence(keys,scope.seasonId,scope.fileId,f);
}
