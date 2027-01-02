import {stmt,type Database} from '../db/port.ts';import type {Principal} from '../auth/service.ts';import {activeSeason} from '../season/active.ts';import {permits} from '../access/policy.ts';import type {ImportKeys} from '../registration/crypto.ts';
import {stageCertificates,approveCertificates,exportCertificates,previewCertificates,operationalReport} from '../certificates/service.ts';
type Authority='LOCAL'|'CLOUD';
async function scope(db:Database,p:Principal,code:string,authority:Authority){const s=await activeSeason(db);const cat=(await db.query<{id:string}>(stmt('SELECT id FROM category WHERE season_id=? AND code=?',s.id,code)))[0];if(!cat||!s.epoch_id||s.authority!==authority||!await permits(db,p,'certificate.manage',{seasonId:s.id,categoryId:cat.id}))throw Error('NOT_FOUND');return {seasonId:s.id,categoryId:cat.id,epochId:s.epoch_id}}
async function approved(db:Database,s:{seasonId:string;categoryId:string}){return (await db.query<{id:string;revision:number}>(stmt("SELECT a.id,n.revision FROM result_approval a JOIN result_snapshot n ON n.id=a.snapshot_id JOIN result_closure c ON c.approval_id=a.id WHERE n.season_id=? AND n.category_id=? AND n.revision=(SELECT MAX(x.revision) FROM result_snapshot x WHERE x.season_id=n.season_id AND x.category_id=n.category_id)",s.seasonId,s.categoryId)))[0]??null}
export async function productCertificateDesk(db:Database,p:Principal,code:string,authority:Authority){
 const s=await scope(db,p,code,authority),head=await approved(db,s);
 const batches=await db.query(stmt(`SELECT b.id,b.kind,b.created_at,b.created_by=? createdBySelf,EXISTS(SELECT 1 FROM certificate_approval a WHERE a.batch_id=b.id) approved,(SELECT COUNT(*) FROM certificate_entry e WHERE e.batch_id=b.id) count,b.approval_id=? current FROM certificate_batch b WHERE b.season_id=? AND b.category_id=? ORDER BY b.created_at DESC`,p.userId,head?.id??'',s.seasonId,s.categoryId));
 const report=await operationalReport(db,p,s,authority);return {resultRevision:head?.revision??null,batches,report};
}
export async function productCertificateAction(db:Database,p:Principal,keys:ImportKeys,code:string,action:string,b:Record<string,unknown>,authority:Authority){
 const s=await scope(db,p,code,authority),key={roster:keys,volunteer:keys};
 if(action==='stage'&&['PARTICIPATION','AWARDS','VOLUNTEER'].includes(String(b.kind))){const head=await approved(db,s);if(!head||head.revision!==b.resultRevision)throw Error('CERTIFICATE_RESULT_REQUIRED');return stageCertificates(db,p,s,head.id,b.kind as 'PARTICIPATION'|'AWARDS'|'VOLUNTEER',key,authority)}
 if(typeof b.batchId!=='string'||!(await db.query(stmt('SELECT 1 FROM certificate_batch WHERE id=? AND season_id=? AND category_id=? AND epoch_id=?',b.batchId,s.seasonId,s.categoryId,s.epochId))).length)throw Error('NOT_FOUND');
 if(action==='preview')return previewCertificates(db,p,b.batchId,key,authority);
 if(action==='approve'&&b.confirmed===true)return approveCertificates(db,p,b.batchId,'ADMIN_PRIVATE_REVIEW',true,key,authority);
 if(action==='export')return exportCertificates(db,p,b.batchId,key,authority);
 throw Error('INVALID_REQUEST');
}
