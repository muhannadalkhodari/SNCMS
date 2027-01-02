import {stmt,type Database,type DbValue,type Statement} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {sha256,hex} from '../auth/crypto.ts';
export type Authority='LOCAL'|'CLOUD';
type Handoff={id:string;season_id:string;prior_epoch_id:string;next_epoch_id:string;next_epoch_no:number;source_authority:Authority;target_authority:Authority;decision_ref:string;actor_id:string;frozen_at:string};
type Row=Record<string,DbValue>;
/** Dedicated SNCMS instance transport. No session tokens, login throttles, transient guards or external files are exported. */
export const transferTables=['user_account','season','category','rule_version','authority_epoch','season_current_rule','scoped_task','role_assignment','audit_event','competition','milestone','team','import_run','registration_response','import_conflict','roster_submission','roster_review','roster_member','supervisor_assignment','change_request','payment','contact_event','file_ref','consent_record','team_profile','import_checkpoint','submission','submission_rev','submission_verification','attendance','inspection_assignment','inspection','venue_resource','schedule_proposal','schedule_slot','round','round_slot','field_layout','field_position','round_task_link','draw','draw_piece','draw_seal','round_attempt','round_judge_assignment','round_camera_assignment','judge_card','judge_card_rev','shared_match_rev','match_card_ref','round_approval','round_score_rev','round_correction_request','evaluation_assignment','evaluation_chief_scope','evaluation_card_rev','evaluation_approval','evaluation_approval_ref','phase_announcement','round_announcement','appeal','appeal_decision','internal_notice','evaluation_correction_request','conduct_event','result_snapshot','result_approval','result_closure','result_publication','authority_handoff','handoff_receipt','paper_manifest','paper_page','paper_review_scope','paper_scan','paper_review','paper_commit','volunteer_application','volunteer_review','volunteer_shift','volunteer_assignment','volunteer_event','skills_entry','certificate_batch','certificate_entry','certificate_approval','round_timing_event','competition_round_group','staff_profile','private_product_evidence','roster_review_evidence','product_schedule_draft','product_schedule_edit','product_skills_reservation','team_withdrawal','support_reservation','tie_break_batch','tie_break_entry','tie_break_draw'] as const;
type TransferTable=typeof transferTables[number];
interface Payload{schema:number;handoff:Handoff;rows:Record<TransferTable,Row[]>}
interface Meta{version:1;handoffId:string;seasonId:string;nextEpochId:string;nextEpochNo:number;source:Authority;target:Authority}
export interface Envelope{meta:Meta;iv:string;ciphertext:string;signature:string}
const encode=new TextEncoder(),decode=new TextDecoder('utf-8',{fatal:true});
const toBytes=(s:string)=>{if(!/^(?:[0-9a-f]{2})+$/.test(s))throw Error('INVALID_HEX');return Uint8Array.from(s.match(/../g)!,x=>parseInt(x,16))};
const identifier=(s:string)=>/^[A-Za-z0-9_-]{1,100}$/.test(s);
const hasSeason=async(db:Database,s:string)=>{const rows=await db.query<{id:string}>(stmt('SELECT id FROM season ORDER BY id'));return rows.length===1&&rows[0]?.id===s};
async function schemaVersion(db:Database){return (await db.query<{n:number}>(stmt('SELECT COALESCE(MAX(version),0) n FROM schema_migration')))[0]!.n}
async function handoff(db:Database,id:string){return (await db.query<Handoff>(stmt('SELECT * FROM authority_handoff WHERE id=?',id)))[0]??null}
export async function freezeAuthority(db:Database,p:Principal,input:{seasonId:string;epochId:string;source:Authority;target:Authority;decisionRef:string},now=new Date()){
 if(input.source===input.target||!['LOCAL','CLOUD'].includes(input.source)||!['LOCAL','CLOUD'].includes(input.target)||!identifier(input.decisionRef)||!await hasSeason(db,input.seasonId)||!await permits(db,p,'technical.operate',{seasonId:input.seasonId},now))throw Error('HANDOFF_SCOPE');
 const old=(await db.query<{id:string;epoch_no:number}>(stmt("SELECT id,epoch_no FROM authority_epoch WHERE season_id=? AND id=? AND authority=? AND state='ACTIVE'",input.seasonId,input.epochId,input.source)))[0];if(!old)throw Error('STALE_AUTHORITY');
 const id=crypto.randomUUID(),next=crypto.randomUUID(),at=now.toISOString(),g=crypto.randomUUID();
 await db.batch([stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM authority_epoch e JOIN role_assignment r ON r.season_id=e.season_id JOIN session ss ON ss.id=? AND ss.user_id=r.user_id JOIN user_account u ON u.id=r.user_id WHERE e.id=? AND e.season_id=? AND e.authority=? AND e.state='ACTIVE' AND r.user_id=? AND r.role_code='SYSTEM_ADMIN' AND r.category_id IS NULL AND r.task_id IS NULL AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE') AND NOT EXISTS(SELECT 1 FROM round_attempt WHERE season_id=? AND state IN('PLANNED','RUNNING')) AND NOT EXISTS(SELECT 1 FROM round_correction_request c JOIN round_attempt a ON a.id=c.attempt_id WHERE a.season_id=? AND c.state='OPEN') AND NOT EXISTS(SELECT 1 FROM evaluation_correction_request c JOIN evaluation_approval a ON a.id=c.prior_approval_id WHERE a.season_id=? AND c.closed_at IS NULL) AND NOT EXISTS(SELECT 1 FROM appeal a WHERE a.season_id=? AND NOT EXISTS(SELECT 1 FROM appeal_decision d WHERE d.appeal_id=a.id)) AND NOT EXISTS(SELECT 1 FROM paper_manifest m JOIN paper_page pg ON pg.manifest_id=m.id JOIN paper_scan sc ON sc.page_id=pg.id WHERE m.season_id=? AND m.print_revision=(SELECT MAX(x.print_revision) FROM paper_manifest x WHERE x.assignment_id=m.assignment_id) AND NOT EXISTS(SELECT 1 FROM paper_commit c WHERE c.manifest_id=m.id)) THEN 1 ELSE 0 END`,g,p.sessionId,old.id,input.seasonId,input.source,p.userId,at,at,input.seasonId,input.seasonId,input.seasonId,input.seasonId,input.seasonId),
 stmt("UPDATE authority_epoch SET state='CLOSED',ended_at=? WHERE id=? AND state='ACTIVE'",at,old.id),
 stmt('INSERT INTO authority_handoff VALUES(?,?,?,?,?,?,?,?,?,?)',id,input.seasonId,old.id,next,old.epoch_no+1,input.source,input.target,input.decisionRef,p.userId,at),
 await auditInsert({seasonId:input.seasonId,epochId:old.id,actorId:p.userId,action:'AUTHORITY_FROZEN',targetKind:'SEASON',targetId:input.seasonId,priorRevision:old.epoch_no,newRevision:old.epoch_no,reasonCode:'HANDOFF_FREEZE',at}),stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,nextEpochId:next,nextEpochNo:old.epoch_no+1,frozenAt:at};
}
const normalized=(rows:Row[])=>rows.map(r=>Object.fromEntries(Object.keys(r).sort().map(k=>[k,r[k]!]))).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
async function collect(db:Database,h:Handoff):Promise<Payload>{
 if(!await hasSeason(db,h.season_id)||(await db.query(stmt("SELECT id FROM authority_epoch WHERE season_id=? AND state='ACTIVE'",h.season_id))).length)throw Error('SOURCE_NOT_FROZEN');
 const rows={} as Payload['rows'];for(const table of transferTables)rows[table]=normalized(await db.query<Row>(stmt('SELECT * FROM '+table)));
 return {schema:await schemaVersion(db),handoff:h,rows};
}
const metadata=(h:Handoff):Meta=>({version:1,handoffId:h.id,seasonId:h.season_id,nextEpochId:h.next_epoch_id,nextEpochNo:h.next_epoch_no,source:h.source_authority,target:h.target_authority});
const aad=(meta:Meta)=>encode.encode(JSON.stringify(meta));
const signed=(e:Omit<Envelope,'signature'>)=>encode.encode(JSON.stringify([e.meta,e.iv,e.ciphertext]));
export async function sealHandoff(db:Database,p:Principal,handoffId:string,encryptionKey:CryptoKey,signingKey:CryptoKey,now=new Date()):Promise<Envelope>{
 const h=await handoff(db,handoffId);if(!h||!await permits(db,p,'technical.operate',{seasonId:h.season_id},now))throw Error('HANDOFF_SCOPE');
 const payload=await collect(db,h),meta=metadata(h),iv=crypto.getRandomValues(new Uint8Array(12)),plain=encode.encode(JSON.stringify(payload));
 if(plain.length>64*1024*1024)throw Error('HANDOFF_SIZE_REVIEW');
 const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(meta)},encryptionKey,plain)),e={meta,iv:hex(iv),ciphertext:hex(cipher)};
 return {...e,signature:hex(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signingKey,signed(e))))};
}
async function unseal(envelope:Envelope,encryptionKey:CryptoKey,sourcePublicKey:CryptoKey){
 const e=envelope;if(!e||e.meta.version!==1||!identifier(e.meta.handoffId)||!identifier(e.meta.seasonId)||!identifier(e.meta.nextEpochId)||!Number.isSafeInteger(e.meta.nextEpochNo)||e.meta.nextEpochNo<2||e.meta.source===e.meta.target||e.iv.length!==24||e.ciphertext.length>130*1024*1024||e.signature.length!==128)throw Error('HANDOFF_ENVELOPE');
 if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},sourcePublicKey,toBytes(e.signature),signed(e)))throw Error('HANDOFF_SIGNATURE');
 let p:Payload;try{p=JSON.parse(decode.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:toBytes(e.iv),additionalData:aad(e.meta)},encryptionKey,toBytes(e.ciphertext)))) as Payload}catch{throw Error('HANDOFF_AUTHENTICATION')}
 if(JSON.stringify(metadata(p.handoff))!==JSON.stringify(e.meta)||Object.keys(p.rows).length!==transferTables.length||transferTables.some(t=>!Array.isArray(p.rows[t])))throw Error('HANDOFF_MANIFEST');
 const old=p.rows.authority_epoch.find(r=>r.id===p.handoff.prior_epoch_id),season=p.rows.season;
 if(!old||old.state!=='CLOSED'||old.authority!==e.meta.source||Number(old.epoch_no)+1!==e.meta.nextEpochNo||p.rows.authority_epoch.some(r=>r.state==='ACTIVE'||Number(r.epoch_no)>=e.meta.nextEpochNo)||season.length!==1||season[0]?.id!==e.meta.seasonId||!p.rows.authority_handoff.some(r=>r.id===p.handoff.id))throw Error('HANDOFF_EPOCH');
 return p;
}
/** Only a clean, isolated staging database may receive a full instance. A live destination must be reconciled separately, never overwritten. */
export async function acceptHandoff(db:Database,envelope:Envelope,target:Authority,encryptionKey:CryptoKey,sourcePublicKey:CryptoKey,now=new Date()){
 if(envelope.meta.target!==target)throw Error('HANDOFF_WRONG_TARGET');
 const payload=await unseal(envelope,encryptionKey,sourcePublicKey),h=payload.handoff,digest=await sha256(JSON.stringify(envelope)),at=now.toISOString();
 if(await schemaVersion(db)!==payload.schema)throw Error('HANDOFF_SCHEMA_MISMATCH');
 const old=(await db.query<{epoch_id:string;envelope_digest:string}>(stmt('SELECT epoch_id,envelope_digest FROM handoff_receipt WHERE handoff_id=?',h.id)))[0];
 if(old){if(old.envelope_digest!==digest)throw Error('HANDOFF_REPLAY_CONFLICT');return {epochId:old.epoch_id,replayed:true};}
 const ops:Statement[]=[];const g='handoff_restore';
 // One atomic transaction: either all rows + new ACTIVE epoch or none. No upsert/overwrite.
 ops.push(stmt('INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN NOT EXISTS(SELECT 1 FROM season) AND NOT EXISTS(SELECT 1 FROM user_account) THEN 1 ELSE 0 END',g));
 for(const t of transferTables){
  const columns=(await db.query<{name:string}>(stmt('PRAGMA table_info('+t+')'))).map(c=>c.name).sort();
  const rows=payload.rows[t];
  // Self-referencing immutable history must precede child rows.
  const order=t==='conduct_event'||t==='result_snapshot'?rows.slice().sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at))||Number(a.revision??0)-Number(b.revision??0)):rows;
  for(const r of order){const keys=Object.keys(r).sort();if(JSON.stringify(keys)!==JSON.stringify(columns)||keys.some(k=>!(/^[a-z_][a-z0-9_]*$/.test(k))||!(typeof r[k]==='string'||typeof r[k]==='number'||r[k]===null)))throw Error('HANDOFF_COLUMN_SCOPE');
   ops.push(stmt('INSERT INTO '+t+'('+keys.join(',')+') VALUES('+keys.map(()=>'?').join(',')+')',...keys.map(k=>r[k]!)));
  }
 }
 ops.push(stmt('INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at,manifest_digest) VALUES(?,?,?,?,?,?,?)',h.next_epoch_id,h.season_id,h.next_epoch_no,target,'ACTIVE',at,digest),
 stmt('INSERT INTO handoff_receipt VALUES(?,?,?,?)',h.id,h.next_epoch_id,digest,at),await auditInsert({seasonId:h.season_id,epochId:h.next_epoch_id,actorId:h.actor_id,action:'AUTHORITY_ACCEPTED',targetKind:'SEASON',targetId:h.season_id,priorRevision:h.next_epoch_no-1,newRevision:h.next_epoch_no,reasonCode:'HANDOFF_ACCEPT',at}),stmt('DELETE FROM write_guard WHERE id=?',g));
 await db.batch(ops);return {epochId:h.next_epoch_id,replayed:false};
}
