import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile,link,rm,stat} from 'node:fs/promises';
import {join,resolve,dirname,basename} from 'node:path';
import {SqliteDatabase} from './sqlite.ts';import {createEncryptedBackup,restoreEncryptedBackup} from './backup.ts';
import {stmt} from '../../core/db/port.ts';import {createPaperOriginals} from '../paper-files.ts';
type Keys={registration:Uint8Array;paper:Uint8Array};
type Scan={scanHash:string;blobDigest:string;size:number};
type Manifest={version:1;createdAt:string;dbFile:string;dbDigest:string;registrationKey:string;paperKey:string;scans:Scan[]};
type Envelope={version:1;iv:string;tag:string;ciphertext:string};
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const hex64=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const backupName=(s:unknown):s is string=>typeof s==='string'&&/^sncms-[0-9TZ-]+-[a-f0-9]{8}\.backup\.json$/.test(s);
const keyCheck=(b:Uint8Array)=>{if(b.length!==32)throw Error('RECOVERY_KEY_SIZE');return b};
const paperKey=(master:Uint8Array)=>createHash('sha256').update('SNCMS-PAPER-ORIGINAL').update(master).digest();
const aad=Buffer.from('SNCMS-PRODUCT-RECOVERY-v1');
function seal(m:Manifest,key:Uint8Array){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',keyCheck(key),iv);c.setAAD(aad);const ciphertext=Buffer.concat([c.update(JSON.stringify(m)),c.final()]);return {version:1 as const,iv:iv.toString('hex'),tag:c.getAuthTag().toString('hex'),ciphertext:ciphertext.toString('base64')}}
function open(raw:string,key:Uint8Array):Manifest{
 let e:Envelope;try{e=JSON.parse(raw) as Envelope;if(e.version!==1||!/^[0-9a-f]{24}$/.test(e.iv)||!/^[0-9a-f]{32}$/.test(e.tag)||typeof e.ciphertext!=='string')throw Error();const d=createDecipheriv('aes-256-gcm',keyCheck(key),Buffer.from(e.iv,'hex'));d.setAAD(aad);d.setAuthTag(Buffer.from(e.tag,'hex'));return JSON.parse(Buffer.concat([d.update(Buffer.from(e.ciphertext,'base64')),d.final()]).toString()) as Manifest}catch{throw Error('RECOVERY_AUTHENTICATION')}
}
async function bounded(path:string,max:number){const s=await stat(path);if(!s.isFile()||s.size>max)throw Error('RECOVERY_FILE_LIMIT');return readFile(path)}
/** Shared immutable ciphertext objects; publish the encrypted manifest only after every referenced artifact is durable. */
async function putBlob(dir:string,bytes:Buffer,digest:string){await mkdir(dir,{recursive:true,mode:0o700});const target=join(dir,digest+'.scan.enc'),temp=await mkdtemp(join(dir,'.blob-'));try{const f=join(temp,'blob');await writeFile(f,bytes,{mode:0o600,flag:'wx'});try{await link(f,target)}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;if(sha(await bounded(target,32*1024*1024))!==digest)throw Error('RECOVERY_BLOB_CORRUPT')}}finally{await rm(temp,{recursive:true,force:true})}}
export async function createProductRecovery(db:SqliteDatabase,destDir:string,key:Uint8Array,keys:Keys,originalDir:string,now=new Date()){
 keyCheck(key);keyCheck(keys.registration);keyCheck(keys.paper);const dir=resolve(destDir);await mkdir(dir,{recursive:true,mode:0o700});
 const backup=await createEncryptedBackup(db,dir,key,now),originals=createPaperOriginals(originalDir,paperKey(keys.paper)),scans:Scan[]=[];
 try{
  // The list comes from the same hot SQLite snapshot, not from subsequent live writes.
  for(const scanHash of backup.paperHashes){if(!hex64(scanHash)||!await originals.get(scanHash))throw Error('RECOVERY_ORIGINAL_MISSING');
   const raw=await bounded(join(originalDir,scanHash+'.scan.enc'),32*1024*1024),blobDigest=sha(raw);await putBlob(join(dir,'paper-blobs'),raw,blobDigest);scans.push({scanHash,blobDigest,size:raw.length});
  }
  const dbBytes=await bounded(backup.path,256*1024*1024),manifest:Manifest={version:1,createdAt:backup.header.createdAt,dbFile:basename(backup.path),dbDigest:sha(dbBytes),registrationKey:Buffer.from(keys.registration).toString('base64'),paperKey:Buffer.from(keys.paper).toString('base64'),scans};
  const temp=await mkdtemp(join(dir,'.product-recovery-'));try{const f=join(temp,'sealed');await writeFile(f,JSON.stringify(seal(manifest,key)),{mode:0o600,flag:'wx'});const path=join(dir,'sncms-'+now.toISOString().replace(/[:.]/g,'-')+'-'+randomBytes(4).toString('hex')+'.product-recovery.json');await link(f,path);return {path,header:backup.header,scanCount:scans.length}}finally{await rm(temp,{recursive:true,force:true})}
 }catch(e){/* No valid product recovery manifest exists for this failed attempt; standalone encrypted DB backup is retained. */throw e}
}
export async function restoreProductRecovery(path:string,destinationDir:string,key:Uint8Array,lossAt:Date,stagingOnly:true){
 if(stagingOnly!==true)throw Error('STAGING_ONLY');keyCheck(key);const start=Date.now(),manifest=open((await bounded(path,4*1024*1024)).toString(),key),dir=dirname(resolve(path)),dest=resolve(destinationDir);
 if(manifest.version!==1||!backupName(manifest.dbFile)||!hex64(manifest.dbDigest)||!Number.isFinite(Date.parse(manifest.createdAt))||Date.parse(manifest.createdAt)>lossAt.getTime()||!Array.isArray(manifest.scans)||manifest.scans.length>3000||new Set(manifest.scans.map(s=>s.scanHash)).size!==manifest.scans.length||manifest.scans.some(s=>!hex64(s.scanHash)||!hex64(s.blobDigest)||!Number.isSafeInteger(s.size)||s.size<29||s.size>32*1024*1024))throw Error('RECOVERY_MANIFEST');
 const registration=keyCheck(Buffer.from(manifest.registrationKey,'base64')),paper=keyCheck(Buffer.from(manifest.paperKey,'base64')),backupPath=join(dir,manifest.dbFile);if(sha(await bounded(backupPath,256*1024*1024))!==manifest.dbDigest)throw Error('RECOVERY_DB_DIGEST');
 await mkdir(dirname(dest),{recursive:true,mode:0o700});await mkdir(dest,{mode:0o700}); // Atomic exclusive destination; existing directories are never used.
 try{
  const dbPath=join(dest,'sncms.sqlite'),r=await restoreEncryptedBackup(backupPath,dbPath,key,lossAt,true);if(r.rpoMs!==lossAt.getTime()-Date.parse(manifest.createdAt))throw Error('RECOVERY_TIME_MISMATCH');
  const snapshot=new SqliteDatabase(dbPath);try{const hashes=(await snapshot.query<{scan_hash:string}>(stmt('SELECT DISTINCT scan_hash FROM paper_scan ORDER BY scan_hash'))).map(x=>x.scan_hash);if(JSON.stringify(hashes)!==JSON.stringify(manifest.scans.map(x=>x.scanHash).sort()))throw Error('RECOVERY_SCAN_SET')}finally{snapshot.close()}
  const originalDir=join(dest,'paper-originals');await mkdir(originalDir,{mode:0o700});const originals=createPaperOriginals(originalDir,paperKey(paper));
  for(const scan of manifest.scans){const bytes=await bounded(join(dir,'paper-blobs',scan.blobDigest+'.scan.enc'),32*1024*1024);if(bytes.length!==scan.size||sha(bytes)!==scan.blobDigest)throw Error('RECOVERY_BLOB_CORRUPT');await writeFile(join(originalDir,scan.scanHash+'.scan.enc'),bytes,{flag:'wx',mode:0o600});if(!await originals.get(scan.scanHash))throw Error('RECOVERY_ORIGINAL_MISSING')}
  await writeFile(join(dest,'product-registration-key'),registration,{flag:'wx',mode:0o600});await writeFile(join(dest,'paper-master-key'),paper,{flag:'wx',mode:0o600});
  // No activation markers, listener, or current DB replacement. Operator reviews and explicitly activates after field procedure.
  await writeFile(join(dest,'RESTORED_STAGING_ONLY'),JSON.stringify({version:1,scanCount:manifest.scans.length,completedAt:new Date().toISOString()}),{flag:'wx',mode:0o600});
  const rtoMs=Date.now()-start;return {...r,destination:dest,rtoMs,targetMet:r.rpoMs<=300_000&&rtoMs<=900_000,scanCount:manifest.scans.length,stagingOnly:true as const};
 }catch(e){await rm(dest,{recursive:true,force:true});throw e}
}
