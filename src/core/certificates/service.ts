import {stmt,type Database,type Statement} from '../db/port.ts';import type {Principal} from '../auth/service.ts';import {permits} from '../access/policy.ts';import {auditInsert} from '../access/audit.ts';import {encryptPayload,decryptPayload,keyedDigest,type ImportKeys} from '../registration/crypto.ts';import {consentStatus} from '../registration/consent.ts';import {publicProjection} from '../results/publication.ts';
type Scope={seasonId:string;categoryId:string;epochId:string};type Kind='PARTICIPATION'|'AWARDS'|'VOLUNTEER';type Keys={roster:ImportKeys;volunteer?:ImportKeys};
type Entry={recipientKey:string;name:string;team:string;title:string;category:string};
const validName=(s:unknown):s is string=>typeof s==='string'&&s.trim().length>0&&s.length<=160&&!/[\u0000-\u001f\u007f]/.test(s);
const labels:Record<string,string>={OVERALL:'الترتيب العام',ROBOTICS:'الروبوتيك',RESEARCH:'البحث',SOCIAL:'التواصل الاجتماعي'};
async function guard(db:Database,p:Principal,s:Scope,authority:'LOCAL'|'CLOUD',now:Date){
 if(!await permits(db,p,'certificate.manage',{seasonId:s.seasonId,categoryId:s.categoryId},now)||!(await db.query(stmt("SELECT id FROM authority_epoch WHERE id=? AND season_id=? AND authority=? AND state='ACTIVE'",s.epochId,s.seasonId,authority))).length)throw Error('NOT_FOUND');
 const id=crypto.randomUUID(),at=now.toISOString();return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM authority_epoch e JOIN role_assignment r ON r.season_id=e.season_id JOIN session ss ON ss.id=? AND ss.user_id=r.user_id JOIN user_account u ON u.id=r.user_id JOIN category c ON c.season_id=e.season_id WHERE e.id=? AND e.season_id=? AND c.id=? AND e.state='ACTIVE' AND e.authority=? AND r.user_id=? AND r.role_code='SEASON_ADMIN' AND r.task_id IS NULL AND (r.category_id IS NULL OR r.category_id=c.id) AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE') THEN 1 ELSE 0 END`,id,p.sessionId,s.epochId,s.seasonId,s.categoryId,authority,p.userId,at,at),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
const countAudit=async(db:Database,s:Scope)=>(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',s.seasonId)))[0]!.n;
const auditFence=(seasonId:string,count:number,id:string)=>stmt('INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN (SELECT COUNT(*) FROM audit_event WHERE season_id=?)=? THEN 1 ELSE 0 END',id,seasonId,count);
async function collect(db:Database,s:Scope,approvalId:string,kind:Kind,keys:Keys){
 const snapshot=(await db.query<{projection_json:string;code:string}>(stmt('SELECT n.projection_json,c.code FROM result_approval a JOIN result_snapshot n ON n.id=a.snapshot_id JOIN result_closure cl ON cl.approval_id=a.id JOIN category c ON c.id=n.category_id AND c.season_id=n.season_id WHERE a.id=? AND n.season_id=? AND n.category_id=? AND n.revision=(SELECT MAX(x.revision) FROM result_snapshot x WHERE x.season_id=n.season_id AND x.category_id=n.category_id)',approvalId,s.seasonId,s.categoryId)))[0];if(!snapshot)throw Error('CERTIFICATE_RESULT_REQUIRED');
 const projection=publicProjection(JSON.parse(snapshot.projection_json)),category=snapshot.code==='SCHOOL'?'المدرسية':'الجامعية',entries:Entry[]=[],review:string[]=[];
 if(kind==='AWARDS'){for(const a of projection.awards)entries.push({recipientKey:a.teamCode+':'+a.track+':'+a.place,name:a.teamName,team:a.teamName,title:'المركز '+a.place+' · '+labels[a.track],category});}
 else if(kind==='PARTICIPATION'){
  const teams=await db.query<{id:string;team_code:string;team_name:string;review_id:string;submission_id:string}>(stmt(`SELECT t.id,t.team_code,COALESCE(t.final_name,t.initial_name) team_name,r.id review_id,r.submission_id FROM team t JOIN roster_submission rs ON rs.team_id=t.id AND rs.state='ACCEPTED' JOIN roster_review r ON r.submission_id=rs.id AND r.decision='LOCKED' AND r.revision=(SELECT MAX(x.revision) FROM roster_review x WHERE x.submission_id=rs.id) WHERE t.season_id=? AND t.category_id=? AND t.registration_status='ACCEPTED' AND t.roster_status='LOCKED' ORDER BY t.team_code`,s.seasonId,s.categoryId));
  for(const t of teams){const consent=await consentStatus(db,t.submission_id),members=await db.query<{id:string;ordinal:number;encrypted_member:string}>(stmt('SELECT id,ordinal,encrypted_member FROM roster_member WHERE review_id=? ORDER BY ordinal',t.review_id));
   for(const member of members){
    const present=(await db.query(stmt(`SELECT a.id FROM attendance a WHERE a.subject_id=? AND a.roster_review_id=? AND a.state='PRESENT' AND a.revision=(SELECT MAX(x.revision) FROM attendance x WHERE x.subject_id=a.subject_id AND x.roster_review_id=a.roster_review_id AND x.event_day=a.event_day AND x.subject_kind=a.subject_kind)`,member.id,t.review_id))).length;
    if(!present)continue;const proof=consent?.members.find(c=>c.ordinal===member.ordinal);if(!proof?.originalVerified||!proof.publicationConsented){review.push(t.team_code+':CONSENT_REVIEW');continue;}
    const data=await decryptPayload(keys.roster,[s.seasonId,t.id,t.review_id,member.id].join(':'),member.encrypted_member) as {name:unknown};if(!validName(data.name)){review.push(t.team_code+':NAME_REVIEW');continue;}
    entries.push({recipientKey:member.id,name:data.name,team:t.team_name,title:'شهادة مشاركة',category});
   }
  }
 }else if(kind==='VOLUNTEER'){
  if(!keys.volunteer)throw Error('VOLUNTEER_KEY_REQUIRED');
  const rows=await db.query<{id:string;encrypted_payload:string}>(stmt(`SELECT DISTINCT a.id,a.encrypted_payload FROM volunteer_application a JOIN volunteer_assignment v ON v.application_id=a.id JOIN volunteer_shift s ON s.id=v.shift_id JOIN volunteer_review r ON r.id=v.accepted_review_id AND r.decision='ACCEPTED' JOIN volunteer_event e ON e.assignment_id=v.id AND e.kind='COMPLETED' WHERE a.season_id=? AND s.category_id=? ORDER BY a.id`,s.seasonId,s.categoryId));
  for(const a of rows){const data=await decryptPayload(keys.volunteer,'volunteer:'+s.seasonId+':'+a.id,a.encrypted_payload) as {name:unknown};if(!validName(data.name)){review.push('VOLUNTEER_NAME_REVIEW');continue}entries.push({recipientKey:a.id,name:data.name,team:'فريق التنظيم',title:'شهادة تطوع',category});}
 }else throw Error('CERTIFICATE_KIND');
 if(!entries.length)review.push('NO_VERIFIED_RECIPIENTS');
 const digest=await keyedDigest(keys.roster,'certificate-batch',[s.seasonId,s.categoryId,approvalId,kind,entries,review]);return {entries,review,digest};
}
export async function stageCertificates(db:Database,p:Principal,s:Scope,approvalId:string,kind:Kind,keys:Keys,authority:'LOCAL'|'CLOUD',now=new Date()){
 const g=await guard(db,p,s,authority,now),audit=await countAudit(db,s),result=await collect(db,s,approvalId,kind,keys);if(result.review.length)throw Error('CERTIFICATE_REVIEW_REQUIRED');
 const id=crypto.randomUUID(),at=now.toISOString(),fence=crypto.randomUUID(),ops:Statement[]=[g.begin,auditFence(s.seasonId,audit,fence),stmt('INSERT INTO certificate_batch VALUES(?,?,?,?,?,?,?,?,?,?)',id,s.seasonId,s.categoryId,s.epochId,approvalId,kind,'SNC-CERT-1',result.digest,p.userId,at)];
 for(const e of result.entries){const entryId=crypto.randomUUID();ops.push(stmt('INSERT INTO certificate_entry VALUES(?,?,?,?)',entryId,id,e.recipientKey,await encryptPayload(keys.roster,'certificate:'+id+':'+entryId,e)))}
 ops.push(await auditInsert({seasonId:s.seasonId,epochId:s.epochId,actorId:p.userId,action:'CERTIFICATE_BATCH',targetKind:'CATEGORY',targetId:s.categoryId,priorRevision:null,newRevision:1,reasonCode:'PRIVATE_CERTIFICATES',at}),stmt('DELETE FROM write_guard WHERE id=?',fence),g.end);await db.batch(ops);return {id,count:result.entries.length,digest:result.digest};
}
type Batch={id:string;season_id:string;category_id:string;epoch_id:string;approval_id:string;kind:Kind;input_digest:string;created_by:string};
async function getBatch(db:Database,id:string){return (await db.query<Batch>(stmt('SELECT * FROM certificate_batch WHERE id=?',id)))[0]??null}
export async function approveCertificates(db:Database,p:Principal,id:string,privacyRef:string,explicitPrivateDistribution:boolean,keys:Keys,authority:'LOCAL'|'CLOUD',now=new Date()){
 const b=await getBatch(db,id);if(!b||b.created_by===p.userId||explicitPrivateDistribution!==true||!/^[A-Za-z0-9_-]{3,100}$/.test(privacyRef))throw Error('CERTIFICATE_APPROVAL_REQUIRED');
 const s={seasonId:b.season_id,categoryId:b.category_id,epochId:b.epoch_id},g=await guard(db,p,s,authority,now),audit=await countAudit(db,s),current=await collect(db,s,b.approval_id,b.kind,keys);if(current.review.length||current.digest!==b.input_digest)throw Error('CERTIFICATE_STALE');
 const at=now.toISOString(),aid=crypto.randomUUID(),fence=crypto.randomUUID();await db.batch([g.begin,auditFence(s.seasonId,audit,fence),stmt('INSERT INTO certificate_approval VALUES(?,?,?,?,?)',aid,id,privacyRef,p.userId,at),await auditInsert({seasonId:s.seasonId,epochId:s.epochId,actorId:p.userId,action:'CERTIFICATE_APPROVED',targetKind:'CATEGORY',targetId:s.categoryId,priorRevision:1,newRevision:1,reasonCode:'PRIVATE_DISTRIBUTION',at}),stmt('DELETE FROM write_guard WHERE id=?',fence),g.end]);return {id:aid};
}
const esc=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function certificateHtml(entries:readonly (Entry&{serial:string})[]){
 return '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>شهادات SNCMS</title><style>@page{size:A4 landscape;margin:0}*{box-sizing:border-box}body{margin:0;font-family:Arial,"Noto Sans Arabic",sans-serif;color:#13333c}.cert{width:297mm;height:210mm;padding:18mm 22mm;text-align:center;border:3mm solid #f58220;position:relative;break-after:page}.cert:last-child{break-after:auto}h1{font-size:34pt;margin:14mm 0 6mm}h2{font-size:34pt;color:#d66916;margin:10mm 0}p{font-size:18pt}.serial{position:absolute;bottom:8mm;left:14mm;font:10pt monospace}.stamp{position:absolute;bottom:15mm;right:20mm;font-size:11pt}.tag{color:#f58220;font-size:20pt;font-weight:bold}</style><body>'+entries.map(e=>'<section class="cert"><div class="tag">SNCMS · تحدي سايبوتس الوطني</div><h1>'+esc(e.title)+'</h1><p>تمنح إلى</p><h2>'+esc(e.name)+'</h2><p>'+esc(e.team)+' · الفئة '+esc(e.category)+'</p><p>تقديراً للمشاركة والجهد المبذول</p><div class="stamp">نسخة تجريبية غير رسمية · موضع الاعتماد الإداري</div><span class="serial" dir="ltr">'+esc(e.serial)+'</span></section>').join('')+'</body></html>';
}
export async function exportCertificates(db:Database,p:Principal,batchId:string,keys:Keys,authority:'LOCAL'|'CLOUD',now=new Date()){
 const b=await getBatch(db,batchId);if(!b||!(await db.query(stmt('SELECT id FROM certificate_approval WHERE batch_id=?',batchId))).length)throw Error('CERTIFICATE_APPROVAL_REQUIRED');
 const s={seasonId:b.season_id,categoryId:b.category_id,epochId:b.epoch_id};await guard(db,p,s,authority,now);
 const audit=await countAudit(db,s),current=await collect(db,s,b.approval_id,b.kind,keys);if(current.review.length||current.digest!==b.input_digest)throw Error('CERTIFICATE_STALE');
 const rows=await db.query<{id:string;encrypted_payload:string}>(stmt('SELECT id,encrypted_payload FROM certificate_entry WHERE batch_id=? ORDER BY id',batchId)),entries=[];
 for(const r of rows)entries.push({...await decryptPayload(keys.roster,'certificate:'+b.id+':'+r.id,r.encrypted_payload) as Entry,serial:r.id});
 if(await countAudit(db,s)!==audit)throw Error('CERTIFICATE_STALE');return {html:certificateHtml(entries),count:entries.length,privateOnly:true as const};
}
export async function operationalReport(db:Database,p:Principal,s:Scope,authority:'LOCAL'|'CLOUD',now=new Date()){
 await guard(db,p,s,authority,now);const n=async(sql:string,...args:string[])=>(await db.query<{n:number}>(stmt(sql,...args)))[0]!.n;
 return {acceptedTeams:await n("SELECT COUNT(*) n FROM team WHERE season_id=? AND category_id=? AND registration_status='ACCEPTED'",s.seasonId,s.categoryId),lockedRosters:await n("SELECT COUNT(*) n FROM team WHERE season_id=? AND category_id=? AND roster_status='LOCKED'",s.seasonId,s.categoryId),approvedRounds:await n("SELECT COUNT(DISTINCT p.attempt_id) n FROM round_approval p JOIN round_attempt a ON a.id=p.attempt_id WHERE a.season_id=? AND a.category_id=?",s.seasonId,s.categoryId),volunteerTasks:await n("SELECT COUNT(*) n FROM volunteer_assignment a JOIN volunteer_shift v ON v.id=a.shift_id WHERE v.season_id=? AND v.category_id=?",s.seasonId,s.categoryId),approvedCertificateBatches:await n("SELECT COUNT(*) n FROM certificate_approval a JOIN certificate_batch b ON b.id=a.batch_id WHERE b.season_id=? AND b.category_id=?",s.seasonId,s.categoryId)};
}

/** Authorized private pre-approval review of actual recipients, not a public projection. */
export async function previewCertificates(db:Database,p:Principal,batchId:string,keys:Keys,authority:'LOCAL'|'CLOUD',now=new Date()){
 const b=await getBatch(db,batchId);if(!b)throw Error('NOT_FOUND');const s={seasonId:b.season_id,categoryId:b.category_id,epochId:b.epoch_id};await guard(db,p,s,authority,now);
 const current=await collect(db,s,b.approval_id,b.kind,keys);if(current.review.length||current.digest!==b.input_digest)throw Error('CERTIFICATE_STALE');
 return {entries:current.entries.map(({name,team,title,category})=>({name,team,title,category})),createdBySelf:b.created_by===p.userId};
}
