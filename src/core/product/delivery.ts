import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';
import {recordSubmission,verifySubmission} from '../operations/submissions.ts';
import type {SubmissionKind} from '../operations/deadlines.ts';
import {assertEvidence,evidenceScope,listEvidence} from './evidence.ts';
const kinds:SubmissionKind[]=['PROFILE','ENGINEERING','RESEARCH_REPORT','RESEARCH_SLIDES','SOCIAL_C1','SOCIAL_C2','SOCIAL_C3','SOCIAL_C4'];
type A='LOCAL'|'CLOUD';
export async function deliveryTeams(db:Database,p:Principal){
 const season=await activeSeason(db),cats=await db.query<{id:string}>(stmt('SELECT id FROM category WHERE season_id=?',season.id));
 const allowed=[];for(const cat of cats){const scope={seasonId:season.id,categoryId:cat.id};if(await permits(db,p,'submission.read',scope)||await permits(db,p,'submission.review',scope))allowed.push(cat.id)}
 if(!allowed.length)throw Error('NOT_FOUND');
 return db.query(stmt(`SELECT t.id,t.team_code code,COALESCE(t.final_name,t.initial_name) name,c.code category,(SELECT COUNT(*) FROM submission s WHERE s.team_id=t.id) received FROM team t JOIN category c ON c.id=t.category_id WHERE t.season_id=? AND t.category_id IN(${allowed.map(()=>'?').join(',')}) ORDER BY c.code,t.team_code LIMIT 500`,season.id,...allowed));
}
export async function deliveryDesk(db:Database,p:Principal,teamId:string){
 const {season,scope}=await evidenceScope(db,teamId),write=await permits(db,p,'submission.write',scope),review=await permits(db,p,'submission.review',scope);
 if(!write&&!review&&!await permits(db,p,'submission.read',scope))throw Error('NOT_FOUND');
 const rows=await db.query<{kind:string;id:string;number:number;source_at:string|null;received_at:string;time_provenance:string;links_json:string;file_id:string|null;accessibility:string|null;deadline_status:string|null;verification:number|null}>(stmt(`SELECT s.kind,r.id,r.number,r.source_at,r.received_at,r.time_provenance,r.links_json,CASE WHEN pe.file_id IS NOT NULL THEN r.file_id ELSE NULL END file_id,v.accessibility,v.deadline_status,v.revision verification FROM submission s JOIN submission_rev r ON r.submission_id=s.id AND r.number=(SELECT MAX(x.number) FROM submission_rev x WHERE x.submission_id=s.id) LEFT JOIN private_product_evidence pe ON pe.file_id=r.file_id LEFT JOIN submission_verification v ON v.submission_rev_id=r.id AND v.revision=(SELECT MAX(x.revision) FROM submission_verification x WHERE x.submission_rev_id=r.id) WHERE s.team_id=? AND s.season_id=?`,teamId,season.id));
 const config=(await db.query<{config_json:string}>(stmt('SELECT r.config_json FROM rule_version r JOIN season_current_rule c ON c.rule_version_id=r.id WHERE c.season_id=?',season.id)))[0],boundary=config?JSON.parse(config.config_json).submissionDeadlineBoundary:null;
 return {write,review,boundaryConfigured:boundary==='EXCLUSIVE'||boundary==='INCLUSIVE',rows:kinds.map(kind=>{const r=rows.find(x=>x.kind===kind);return {kind,revision:r?.number??0,receivedAt:r?.received_at??null,sourceAt:r?.source_at??null,provenance:r?.time_provenance??null,verification:r?.verification??0,accessibility:r?.accessibility??null,deadline:r?.deadline_status??null,links:r?JSON.parse(r.links_json):[],hasFile:!!r?.file_id,fileId:r?.file_id??null}}),files:await listEvidence(db,p,teamId,'DELIVERY')};
}
export async function deliveryAction(db:Database,p:Principal,teamId:string,action:string,b:Record<string,unknown>,authority:A,now=new Date()){
 const {season,scope}=await evidenceScope(db,teamId);if(!season.epoch_id||season.authority!==authority||!kinds.includes(b.kind as SubmissionKind)||!Number.isSafeInteger(b.revision))throw Error('INVALID_SUBMISSION');
 const kind=b.kind as SubmissionKind;
 if(action==='receive'){
  if(!await permits(db,p,'submission.write',scope)||typeof b.direct!=='boolean'||!(typeof b.fileId==='string'||b.fileId===null)||!Array.isArray(b.links)||b.links.some(l=>typeof l!=='string'))throw Error('NOT_FOUND');
  if(b.fileId)await assertEvidence(db,teamId,'DELIVERY',b.fileId as string);
  if(['ENGINEERING','RESEARCH_REPORT','RESEARCH_SLIDES'].includes(kind)&&!b.fileId)throw Error('PDF_REQUIRED');
  // Server receipt is the source time only for explicitly received-now items. No user-entered backdating or provider attribution.
  return recordSubmission(db,p,{teamId,kind,expectedRevision:b.revision as number,epochId:season.epoch_id,sourceAt:b.direct?now.toISOString():null,timeProvenance:b.direct?'MANUAL_EVIDENCE':'UNVERIFIED',fileId:b.fileId as string|null,links:b.links as string[],evidenceRef:typeof b.fileId==='string'?b.fileId:'manual-receipt-'+crypto.randomUUID()},authority,now);
 }
 if(action==='verify'){
  if(!await permits(db,p,'submission.review',scope)||!['VALID','INVALID','REVIEW_REQUIRED'].includes(String(b.accessibility)))throw Error('NOT_FOUND');
  const r=(await db.query<{id:string;file_id:string|null;config_json:string}>(stmt('SELECT r.id,r.file_id,rv.config_json FROM submission s JOIN submission_rev r ON r.submission_id=s.id JOIN rule_version rv ON rv.id=r.rule_version_id WHERE s.team_id=? AND s.season_id=? AND s.kind=? AND r.number=(SELECT MAX(x.number) FROM submission_rev x WHERE x.submission_id=s.id)',teamId,season.id,kind)))[0];
  if(!r)throw Error('NOT_FOUND');
  if(b.accessibility==='VALID'&&['ENGINEERING','RESEARCH_REPORT','RESEARCH_SLIDES'].includes(kind)){if(!r.file_id)throw Error('EVIDENCE_REQUIRED');await assertEvidence(db,teamId,'DELIVERY',r.file_id)}
  const c=JSON.parse(r.config_json).submissionDeadlineBoundary,boundary=c==='INCLUSIVE'||c==='EXCLUSIVE'?c:null;
  const engineeringEvidence=kind==='ENGINEERING'&&Number.isSafeInteger(b.pages)&&typeof b.contentVerified==='boolean'?{pagesExcludingCover:b.pages as number,contentVerified:b.contentVerified}:undefined;
  return verifySubmission(db,p,{revisionId:r.id,expectedRevision:b.revision as number,epochId:season.epoch_id,accessibility:b.accessibility as 'VALID'|'INVALID'|'REVIEW_REQUIRED',boundary,reasonCode:'HUMAN_EVIDENCE_REVIEW',...(engineeringEvidence?{engineeringEvidence}:{})},authority,now);
 }
 throw Error('NOT_FOUND');
}
