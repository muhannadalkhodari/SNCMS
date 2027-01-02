import {readFileSync} from 'node:fs';
import {restoreEncryptedBackup} from './db/backup.ts';
import {restoreProductRecovery} from './db/product-recovery.ts';
const [source,destination,keyFile,lossAt]=process.argv.slice(2);
if(!source||!destination||!keyFile||!lossAt||!Number.isFinite(Date.parse(lossAt)))throw Error('Usage: node restore.mjs BACKUP_FILE NEW_STAGING_DB KEY_FILE LOSS_AT_ISO');
const key=readFileSync(keyFile),loss=new Date(lossAt);const result=source.endsWith('.product-recovery.json')?await restoreProductRecovery(source,destination,key,loss,true):await restoreEncryptedBackup(source,destination,key,loss,true);
console.log(JSON.stringify({status:'STAGING_ONLY',rpoMs:result.rpoMs,rtoMs:result.rtoMs,targetMet:result.targetMet,restoredAuditCount:result.restoredAuditCount,...('scanCount' in result?{scanCount:result.scanCount}:{})}));
