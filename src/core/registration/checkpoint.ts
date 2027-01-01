import {auditInsert} from '../access/audit.ts';
import {stmt,type Database,type Statement} from '../db/port.ts';
/** Keep each source row atomic. A complete-snapshot preview detects cross-partition duplicates first.
 * On failure completed batches remain traceable and replay is idempotent; never report a partial run as committed.
 * This is exclusive maintenance work, not live cloud import; production orchestration must respect provider invocation limits. */
export interface ImportActor {userId:string;sessionId:string;epochId:string}
export async function commitImportPlan(db:Database,input:{runId:string;seasonId:string;sourceKey:string;sourceKind:'FORM1'|'FORM2';schemaDigest:string;rowCount:number;review:boolean;createdAt:string;groups:readonly Statement[][];actor?:ImportActor}){
 const batches:Statement[][]=[];let current:Statement[]=[];
 for(const group of input.groups){
  if(group.length>35)throw Error('IMPORT_ROW_TOO_LARGE');
  if(current.length+group.length>35){batches.push(current);current=[]}
  current.push(...group);
 }
 if(current.length)batches.push(current);
 const guarded=async(commands:Statement[])=>{
  const actor=input.actor;if(!actor){await db.batch(commands);return}
  const id=crypto.randomUUID(),at=new Date().toISOString();
  await db.batch([stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(
   SELECT 1 FROM authority_epoch e JOIN role_assignment ra ON ra.season_id=e.season_id AND ra.user_id=?
   JOIN session s ON s.id=? AND s.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id
   WHERE e.id=? AND e.season_id=? AND e.state='ACTIVE' AND e.authority='LOCAL' AND ra.role_code='REGISTRATION'
   AND ra.state='ACTIVE' AND ra.category_id IS NULL AND ra.task_id IS NULL AND (ra.valid_until IS NULL OR ra.valid_until>?)
   AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE') THEN 1 ELSE 0 END`,id,actor.userId,actor.sessionId,actor.epochId,input.seasonId,at,at),...commands,stmt('DELETE FROM write_guard WHERE id=?',id)]);
 };
 await guarded([stmt('INSERT INTO import_run(id,season_id,source_key,source_kind,schema_digest,status,row_count,created_at) VALUES(?,?,?,?,?,?,?,?)',input.runId,input.seasonId,input.sourceKey,input.sourceKind,input.schemaDigest,'REVIEW',input.rowCount,input.createdAt),stmt('INSERT INTO import_checkpoint(run_id,season_id,source_key,source_kind,state,total_batches,actor_id,epoch_id) VALUES(?,?,?,?,?,?,?,?)',input.runId,input.seasonId,input.sourceKey,input.sourceKind,'RUNNING',batches.length,input.actor?.userId??null,input.actor?.epochId??null)]);
 try{
  for(const batch of batches)await guarded([...batch,stmt('UPDATE import_checkpoint SET committed_batches=committed_batches+1 WHERE run_id=? AND state=?',input.runId,'RUNNING')]);
  const actor=input.actor;
  await guarded([stmt("UPDATE import_checkpoint SET state='COMPLETE' WHERE run_id=? AND committed_batches=total_batches",input.runId),stmt('UPDATE import_run SET status=? WHERE id=?',input.review?'REVIEW':'COMMITTED',input.runId),...(actor?[await auditInsert({seasonId:input.seasonId,epochId:actor.epochId,actorId:actor.userId,action:'REGISTRATION_IMPORT',targetKind:'IMPORT_RUN',targetId:input.runId,priorRevision:null,newRevision:null,reasonCode:input.review?'REVIEW_REQUIRED':'STAGED',at:new Date().toISOString()})]:[])]);
 }catch(e){
  try{await db.batch([stmt("UPDATE import_checkpoint SET state='FAILED' WHERE run_id=? AND state='RUNNING'",input.runId)])}catch{/* prior batches still traceable; recovery required */}
  throw e;
 }
}
