import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm,link,stat} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {SqliteDatabase} from './sqlite.ts';
import {migrations,migrate} from '../../core/db/migrations.ts';
import {stmt} from '../../core/db/port.ts';
type BackupHeader={version:1;createdAt:string;plainDigest:string;size:number;schema:number;auditCount:number;lastAuditAt:string|null};
type BackupBundle={header:BackupHeader;iv:string;tag:string;ciphertext:string};
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
const keyCheck=(key:Uint8Array)=>{if(key.length!==32)throw Error('BACKUP_KEY_SIZE');return key};
async function verifyDb(path:string){
 const d=new SqliteDatabase(path);
 try{const integrity=await d.query<{integrity_check:string}>(stmt('PRAGMA integrity_check'));if(integrity.length!==1||integrity[0]?.integrity_check!=='ok'||(await d.query(stmt('PRAGMA foreign_key_check'))).length)throw Error('BACKUP_DB_INTEGRITY');
  const schema=(await d.query<{n:number}>(stmt('SELECT MAX(version) n FROM schema_migration')))[0]?.n;if(schema!==migrations.length)throw Error('BACKUP_SCHEMA_MISMATCH');await migrate(d);
  const a=(await d.query<{n:number;last:string|null}>(stmt('SELECT COUNT(*) n,MAX(at) last FROM audit_event')))[0]!;
  const scans=await d.query<{scan_hash:string}>(stmt('SELECT DISTINCT scan_hash FROM paper_scan ORDER BY scan_hash'));
  return {schema,auditCount:a.n,lastAuditAt:a.last,paperHashes:scans.map(x=>x.scan_hash)};
 }finally{d.close()}
}
export async function createEncryptedBackup(db:SqliteDatabase,destDir:string,key:Uint8Array,now=new Date()){
 keyCheck(key);const dir=resolve(destDir);await mkdir(dir,{recursive:true,mode:0o700});const temp=await mkdtemp(join(dir,'.backup-'));const plain=join(temp,'snapshot.sqlite'),out=join(temp,'sealed.json');
 try{await db.backupTo(plain);const {paperHashes,...info}=await verifyDb(plain),bytes=await readFile(plain),header:BackupHeader={version:1,createdAt:now.toISOString(),plainDigest:hash(bytes),size:bytes.length,...info};
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(JSON.stringify(header)));const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()]),bundle:BackupBundle={header,iv:iv.toString('hex'),tag:cipher.getAuthTag().toString('hex'),ciphertext:ciphertext.toString('base64')};
  await writeFile(out,JSON.stringify(bundle),{mode:0o600,flag:'wx'});
  const final=join(dir,'sncms-'+now.toISOString().replace(/[:.]/g,'-')+'-'+randomBytes(4).toString('hex')+'.backup.json');await link(out,final);return {path:final,header,paperHashes};
 }finally{await rm(temp,{recursive:true,force:true})}
}
export async function restoreEncryptedBackup(path:string,destination:string,key:Uint8Array,lossAt:Date,stagingOnly:true){
 keyCheck(key);if(stagingOnly!==true)throw Error('STAGING_ONLY');const start=Date.now(),info=await stat(path);if(info.size>256*1024*1024)throw Error('BACKUP_SIZE_REVIEW');
 const bundle=JSON.parse(await readFile(path,'utf8')) as BackupBundle,h=bundle.header;
 if(!h||h.version!==1||h.schema!==migrations.length||!Number.isFinite(Date.parse(h.createdAt))||Date.parse(h.createdAt)>lossAt.getTime()||!/^[0-9a-f]{24}$/.test(bundle.iv)||!/^[0-9a-f]{32}$/.test(bundle.tag))throw Error('BACKUP_FORMAT');
 let plain:Buffer;try{const d=createDecipheriv('aes-256-gcm',key,Buffer.from(bundle.iv,'hex'));d.setAAD(Buffer.from(JSON.stringify(h)));d.setAuthTag(Buffer.from(bundle.tag,'hex'));plain=Buffer.concat([d.update(Buffer.from(bundle.ciphertext,'base64')),d.final()])}catch{throw Error('BACKUP_AUTHENTICATION')}
 if(plain.length!==h.size||hash(plain)!==h.plainDigest)throw Error('BACKUP_DIGEST');
 const dest=resolve(destination),dir=dirname(dest);await mkdir(dir,{recursive:true,mode:0o700});const temp=await mkdtemp(join(dir,'.restore-')),file=join(temp,'snapshot.sqlite');
 try{
  await writeFile(file,plain,{mode:0o600,flag:'wx'});const actual=await verifyDb(file);if(actual.schema!==h.schema||actual.auditCount!==h.auditCount||actual.lastAuditAt!==h.lastAuditAt)throw Error('BACKUP_MANIFEST');
  const db=new SqliteDatabase(file);try{await db.batch([stmt('UPDATE session SET revoked_at=? WHERE revoked_at IS NULL',new Date().toISOString())])}finally{db.close()}
  // Atomic no-overwrite handoff. No synthetic marker or network service is enabled.
  await link(file,dest);const rpoMs=lossAt.getTime()-Date.parse(h.createdAt),rtoMs=Date.now()-start;
  return {destination:dest,restoredAuditCount:h.auditCount,lastAuditAt:h.lastAuditAt,rpoMs,rtoMs,targetMet:rpoMs<=300_000&&rtoMs<=900_000,stagingOnly:true as const};
 }finally{await rm(temp,{recursive:true,force:true})}
}
export function startBackupSchedule(db:SqliteDatabase,dir:string,key:Uint8Array,intervalMs=180_000,onResult:(result:{ok:boolean;at:string;path?:string;reason?:string})=>void=()=>{},backup:()=>Promise<{path:string;header:{createdAt:string}}>=()=>createEncryptedBackup(db,dir,key)){
 if(intervalMs<1000||intervalMs>240_000)throw Error('BACKUP_INTERVAL');
 let running:Promise<void>|null=null,stopped=false;
 const run=()=>{if(stopped||running)return;running=backup().then(r=>onResult({ok:true,at:r.header.createdAt,path:r.path})).catch(()=>onResult({ok:false,at:new Date().toISOString(),reason:'BACKUP_FAILED'})).finally(()=>{running=null})};
 run();const timer=setInterval(run,intervalMs);return {stop:async()=>{stopped=true;clearInterval(timer);await running},run};
}
