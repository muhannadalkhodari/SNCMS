import type {Principal} from '../auth/service.ts';
import {stmt,type Database} from '../db/port.ts';
import {permits} from '../access/policy.ts';
import {decryptPayload,type ImportKeys} from '../registration/crypto.ts';
import type {RosterPayload} from '../registration/form2.ts';
import {consentStatus,recordConsent,type ConsentEvidence} from '../registration/consent.ts';
import {reviewRoster,lockRoster} from '../registration/roster.ts';
import {hasVerifiedPayment,recordPayment} from '../registration/payment.ts';
import type {VerifiedEvidence} from '../registration/eligibility.ts';
import {assertEvidence,evidenceScope,listEvidence} from './evidence.ts';
type A='LOCAL'|'CLOUD';
async function current(db:Database,teamId:string){
 const {season,team,scope}=await evidenceScope(db,teamId);
 const row=(await db.query<{id:string;state:string;declared_count:number;team_revision:number;roster_status:string;source_key:string;identity_key:string;fingerprint:string;encrypted_payload:string}>(stmt("SELECT rs.id,rs.state,rs.declared_count,t.revision team_revision,t.roster_status,r.source_key,r.identity_key,r.fingerprint,r.encrypted_payload FROM roster_submission rs JOIN team t ON t.id=rs.team_id AND t.season_id=rs.season_id JOIN registration_response r ON r.id=rs.response_id WHERE rs.team_id=? AND rs.season_id=? AND rs.state IN('SUBMITTED','ACCEPTED') ORDER BY rs.created_at DESC LIMIT 1",teamId,season.id)))[0];
 return {season,team,scope,row};
}
export async function rosterReviewDesk(db:Database,keys:ImportKeys,p:Principal,teamId:string){
 const {season,scope,row}=await current(db,teamId),write=await permits(db,p,'registration.write',scope),review=await permits(db,p,'registration.review',scope);
 if(!write&&!review&&!await permits(db,p,'registration.read',scope))throw Error('NOT_FOUND');
 if(!row)return {available:false,write,review};
 const payload=await decryptPayload(keys,[season.id,row.source_key,row.identity_key,row.fingerprint].join(':'),row.encrypted_payload) as RosterPayload;
 const head=(await db.query<{id:string;revision:number;decision:string;reason_codes:string}>(stmt('SELECT id,revision,decision,reason_codes FROM roster_review WHERE submission_id=? ORDER BY revision DESC LIMIT 1',row.id)))[0]??null;
 const consent=await consentStatus(db,row.id),revisions=await db.query<{member_ordinal:number;revision:number;file_id:string|null;signer_type:string;page1_signed:number;page2_signed:number;identity_verified:number;publication_consent:number}>(stmt('SELECT c.member_ordinal,c.revision,CASE WHEN pe.file_id IS NOT NULL THEN c.file_id ELSE NULL END file_id,c.signer_type,c.page1_signed,c.page2_signed,c.identity_verified,c.publication_consent FROM consent_record c LEFT JOIN private_product_evidence pe ON pe.file_id=c.file_id WHERE c.submission_id=? AND c.revision=(SELECT MAX(x.revision) FROM consent_record x WHERE x.submission_id=c.submission_id AND x.member_ordinal=c.member_ordinal)',row.id));
 return {available:true,write,review,revision:row.team_revision,locked:row.roster_status==='LOCKED',paid:await hasVerifiedPayment(db,teamId,season.id),head:head?{id:head.id,revision:head.revision,decision:head.decision,reasons:JSON.parse(head.reason_codes),evidenced:!!(await db.query(stmt('SELECT review_id FROM roster_review_evidence WHERE review_id=?',head.id)))[0]}:null,
  members:payload.members.map((m,i)=>({ordinal:i+1,name:m.name,institution:m.institution,grade:m.gradeRaw,birthDate:m.birthDateRaw,consent:consent?.members[i]?.digitalVerified??false,record:revisions.find(v=>v.member_ordinal===i+1)??null})),
  supervisor:payload.supervisor?{name:payload.supervisor.name,declaredAdult:payload.supervisor.ageConfirmation}:null,files:{roster:await listEvidence(db,p,teamId,'ROSTER'),consent:await listEvidence(db,p,teamId,'CONSENT')}};
}
export async function actionRoster(db:Database,keys:ImportKeys,p:Principal,teamId:string,action:string,b:Record<string,unknown>,authority:A){
 const {season,scope,row}=await current(db,teamId);if(!row||!season.epoch_id||season.authority!==authority||row.roster_status==='LOCKED')throw Error('NOT_FOUND');
 if(action==='review'){
  if(!await permits(db,p,'registration.review',scope)||typeof b.fileId!=='string'||!Number.isSafeInteger(b.revision)||!b.evidence||typeof b.evidence!=='object')throw Error('NOT_FOUND');
  const e=b.evidence as Record<string,unknown>,fields=['residency','enrolled','supervisorAge18','supervisorAttendance'];if(Object.keys(e).length!==4||fields.some(k=>typeof e[k]!=='boolean'&&e[k]!==null))throw Error('INVALID_REVIEW');
  await assertEvidence(db,teamId,'ROSTER',b.fileId);return reviewRoster(db,keys,p,{submissionId:row.id,epochId:season.epoch_id,expectedTeamRevision:b.revision as number,evidence:e as unknown as VerifiedEvidence,fileId:b.fileId});
 }
 if(action==='consent'){
  if(!await permits(db,p,'registration.write',scope)||typeof b.fileId!=='string'||!Number.isSafeInteger(b.ordinal)||!Number.isSafeInteger(b.revision)||typeof b.templateVersion!=='string'||!b.evidence||typeof b.evidence!=='object')throw Error('NOT_FOUND');
  const e=b.evidence as Record<string,unknown>,fields=['page1Signed','page2Signed','identityVerified','publicationConsent'];if(Object.keys(e).length!==5||!['GUARDIAN','LEGAL_GUARDIAN','STUDENT','UNKNOWN'].includes(String(e.signer))||fields.some(k=>typeof e[k]!=='boolean'))throw Error('INVALID_REVIEW');
  await assertEvidence(db,teamId,'CONSENT',b.fileId);return recordConsent(db,p,{submissionId:row.id,epochId:season.epoch_id,ordinal:b.ordinal as number,expectedRevision:b.revision as number,templateVersion:b.templateVersion,fileId:b.fileId,evidence:{...e,originalChecked:false} as unknown as ConsentEvidence});
 }
 if(action==='lock'){
  if(!await permits(db,p,'registration.review',scope)||typeof b.reviewId!=='string'||!Number.isSafeInteger(b.revision))throw Error('NOT_FOUND');
  if(!(await db.query(stmt('SELECT review_id FROM roster_review_evidence WHERE review_id=?',b.reviewId))).length)throw Error('EVIDENCE_REQUIRED');
  return lockRoster(db,keys,p,{submissionId:row.id,epochId:season.epoch_id,reviewId:b.reviewId,expectedTeamRevision:b.revision as number});
 }
 throw Error('NOT_FOUND');
}
export async function confirmReceipt(db:Database,p:Principal,teamId:string,b:Record<string,unknown>,authority:A){
 const {season,scope}=await evidenceScope(db,teamId);if(!season.epoch_id||season.authority!==authority||!await permits(db,p,'finance.review',scope))throw Error('NOT_FOUND');
 if(typeof b.fileId!=='string'||typeof b.currency!=='string'||!Number.isSafeInteger(b.amountMinor)||!Number.isSafeInteger(b.revision))throw Error('INVALID_RECEIPT');
 await assertEvidence(db,teamId,'RECEIPT',b.fileId);
 return recordPayment(db,p,{teamId,epochId:season.epoch_id,expectedRevision:b.revision as number,status:'CONFIRMED',amountMinor:b.amountMinor as number,currency:b.currency,evidenceRef:b.fileId,reasonCode:'MANUAL_RECEIPT_REVIEW'});
}
