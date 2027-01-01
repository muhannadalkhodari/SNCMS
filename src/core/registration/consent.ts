import {stmt,type Database,type Statement} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
export type ConsentEvidence={signer:'GUARDIAN'|'LEGAL_GUARDIAN'|'STUDENT'|'UNKNOWN';page1Signed:boolean;page2Signed:boolean;identityVerified:boolean;publicationConsent:boolean;originalChecked:boolean}
type Scope={submission_id:string;season_id:string;team_id:string;category_id:string;code:string;declared_count:number;state:string};
async function scope(db:Database,id:string){
 return (await db.query<Scope>(stmt('SELECT rs.id submission_id,rs.season_id,rs.team_id,t.category_id,c.code,rs.declared_count,rs.state FROM roster_submission rs JOIN team t ON t.id=rs.team_id AND t.season_id=rs.season_id JOIN category c ON c.season_id=t.season_id AND c.id=t.category_id WHERE rs.id=?',id)))[0]??null;
}
export function digitallyValid(category:string,e:ConsentEvidence){
 return e.page1Signed&&e.page2Signed&&e.identityVerified&&(category==='SCHOOL'?e.signer==='GUARDIAN'||e.signer==='LEGAL_GUARDIAN':category==='UNI'&&e.signer==='STUDENT');
}
type ConsentRow={member_ordinal:number;signer_type:ConsentEvidence['signer'];page1_signed:number;page2_signed:number;identity_verified:number;publication_consent:number;original_checked:number;classification:string;mime:string};
export async function consentStatus(db:Database,submissionId:string){
 const s=await scope(db,submissionId);if(!s)return null;
 const rows=await db.query<ConsentRow>(stmt(`SELECT cr.member_ordinal,cr.signer_type,cr.page1_signed,cr.page2_signed,cr.identity_verified,cr.publication_consent,cr.original_checked,f.classification,f.mime FROM consent_record cr JOIN file_ref f ON f.id=cr.file_id AND f.season_id=cr.season_id
 WHERE cr.submission_id=? AND cr.season_id=? AND cr.team_id=? AND cr.revision=(SELECT MAX(x.revision) FROM consent_record x WHERE x.submission_id=cr.submission_id AND x.member_ordinal=cr.member_ordinal) ORDER BY cr.member_ordinal`,submissionId,s.season_id,s.team_id));
 const members=Array.from({length:s.declared_count},(_,i)=>{
  const r=rows.find(x=>x.member_ordinal===i+1);
  const valid=!!r&&r.classification==='PRIVATE'&&r.mime==='application/pdf'&&digitallyValid(s.code,{signer:r.signer_type,page1Signed:!!r.page1_signed,page2Signed:!!r.page2_signed,identityVerified:!!r.identity_verified,publicationConsent:!!r.publication_consent,originalChecked:!!r.original_checked});
  return {ordinal:i+1,digitalVerified:valid,publicationConsented:valid&&!!r?.publication_consent,originalVerified:valid&&!!r?.original_checked};
 });
 return {members,digitalComplete:members.every(x=>x.digitalVerified),publicationComplete:members.every(x=>x.publicationConsented),originalComplete:members.every(x=>x.originalVerified)};
}
/** Repeat the digital prerequisite inside the roster lock transaction, not just before it. */
export function consentGuard(submissionId:string,id:string,requirePublication=false):Statement{
 return stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM roster_submission rs JOIN team t ON t.id=rs.team_id AND t.season_id=rs.season_id JOIN category c ON c.id=t.category_id AND c.season_id=t.season_id
 WHERE rs.id=? AND rs.declared_count=(SELECT COUNT(*) FROM consent_record cr JOIN file_ref f ON f.id=cr.file_id AND f.season_id=cr.season_id
 WHERE cr.submission_id=rs.id AND cr.season_id=rs.season_id AND cr.team_id=rs.team_id AND cr.member_ordinal<=rs.declared_count
 AND cr.revision=(SELECT MAX(x.revision) FROM consent_record x WHERE x.submission_id=cr.submission_id AND x.member_ordinal=cr.member_ordinal)
 AND cr.page1_signed=1 AND cr.page2_signed=1 AND cr.identity_verified=1 ${requirePublication?'AND cr.publication_consent=1':''} AND f.classification='PRIVATE' AND f.mime='application/pdf'
 AND ((c.code='SCHOOL' AND cr.signer_type IN('GUARDIAN','LEGAL_GUARDIAN')) OR (c.code='UNI' AND cr.signer_type='STUDENT')))) THEN 1 ELSE 0 END`,id,submissionId);
}
/** Metadata for a file already stored by trusted private adapter. No public locator or actual upload here. */
export async function registerPrivateFile(db:Database,input:{seasonId:string;privateLocator:string;checksum:string;mime:string;byteSize:number},now=new Date().toISOString()){
 if(!/^[A-Za-z0-9_-]{1,160}$/.test(input.privateLocator)||!/^[a-f0-9]{64}$/.test(input.checksum)||!['application/pdf','image/png','image/jpeg','image/webp'].includes(input.mime)||!Number.isSafeInteger(input.byteSize)||input.byteSize<=0)throw Error('INVALID_FILE_METADATA');
 const id=crypto.randomUUID();
 await db.batch([stmt('INSERT INTO file_ref(id,season_id,private_locator,checksum,mime,byte_size,classification,created_at) VALUES(?,?,?,?,?,?,?,?)',id,input.seasonId,input.privateLocator,input.checksum,input.mime,input.byteSize,'PRIVATE',now)]);
 return id;
}
export async function recordConsent(db:Database,p:Principal,input:{submissionId:string;epochId:string;ordinal:number;expectedRevision:number;templateVersion:string;fileId:string;evidence:ConsentEvidence},now=new Date()){
 const s=await scope(db,input.submissionId);if(!s||!await permits(db,p,'registration.write',{seasonId:s.season_id,categoryId:s.category_id},now))throw Error('NOT_FOUND');
 if(!Number.isInteger(input.ordinal)||input.ordinal<1||input.ordinal>s.declared_count||!/^[A-Za-z0-9._-]{1,32}$/.test(input.templateVersion))throw Error('INVALID_CONSENT_INPUT');
 const f=(await db.query<{id:string}>(stmt("SELECT id FROM file_ref WHERE id=? AND season_id=? AND classification='PRIVATE' AND mime='application/pdf'",input.fileId,s.season_id)))[0];
 if(!f)throw Error('PRIVATE_PDF_REQUIRED');
 const prior=(await db.query<{revision:number}>(stmt('SELECT COALESCE(MAX(revision),0) revision FROM consent_record WHERE submission_id=? AND member_ordinal=?',s.submission_id,input.ordinal)))[0]?.revision??0;
 if(prior!==input.expectedRevision)throw Error('STALE_CONSENT');
 if(!['GUARDIAN','LEGAL_GUARDIAN','STUDENT','UNKNOWN'].includes(input.evidence.signer)||[input.evidence.page1Signed,input.evidence.page2Signed,input.evidence.identityVerified,input.evidence.publicationConsent,input.evidence.originalChecked].some(v=>typeof v!=='boolean'))throw Error('INVALID_EVIDENCE');
 if(input.evidence.originalChecked&&!digitallyValid(s.code,input.evidence))throw Error('DIGITAL_VERIFICATION_REQUIRED');
 const at=now.toISOString(),id=crypto.randomUUID(),g=crypto.randomUUID(),revision=prior+1;
 const audit=await auditInsert({seasonId:s.season_id,epochId:input.epochId,actorId:p.userId,action:'CONSENT_REVIEW',targetKind:'TEAM',targetId:s.team_id,priorRevision:prior,newRevision:revision,reasonCode:digitallyValid(s.code,input.evidence)?'DIGITAL_VERIFIED':'REVIEW_REQUIRED',at});
 await db.batch([
 stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(
  SELECT 1 FROM roster_submission rs JOIN team t ON t.id=rs.team_id AND t.season_id=rs.season_id JOIN authority_epoch e ON e.season_id=t.season_id
  JOIN role_assignment ra ON ra.season_id=t.season_id AND ra.user_id=? JOIN session ss ON ss.id=? AND ss.user_id=ra.user_id JOIN user_account u ON ra.user_id=u.id
  WHERE rs.id=? AND t.season_id=? AND t.category_id=? AND e.id=? AND e.state='ACTIVE' AND ra.role_code='REGISTRATION' AND ra.state='ACTIVE'
  AND ra.task_id IS NULL AND (ra.category_id IS NULL OR ra.category_id=t.category_id) AND (ra.valid_until IS NULL OR ra.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE'
  AND COALESCE((SELECT MAX(revision) FROM consent_record WHERE submission_id=rs.id AND member_ordinal=?),0)=?) THEN 1 ELSE 0 END`,g,p.userId,p.sessionId,s.submission_id,s.season_id,s.category_id,input.epochId,at,at,input.ordinal,prior),
 stmt('INSERT INTO consent_record(id,season_id,team_id,submission_id,member_ordinal,revision,template_version,file_id,signer_type,page1_signed,page2_signed,identity_verified,publication_consent,original_checked,reviewer_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,s.season_id,s.team_id,s.submission_id,input.ordinal,revision,input.templateVersion,input.fileId,input.evidence.signer,+input.evidence.page1Signed,+input.evidence.page2Signed,+input.evidence.identityVerified,+input.evidence.publicationConsent,+input.evidence.originalChecked,p.userId,at),
 audit,stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,revision};
}
