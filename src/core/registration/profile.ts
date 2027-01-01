import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {consentStatus,consentGuard} from './consent.ts';
export interface ProfileDraft {bio:string;organization:string|null;links:string[];groupPhotoId:string|null}
const allowedHosts=new Set(['facebook.com','www.facebook.com','instagram.com','www.instagram.com','tiktok.com','www.tiktok.com']);
const risky=(s:string)=>/@|(?:\+?\d[\d\s().-]{7,}\d)|\b\d{4}-\d{2}-\d{2}\b/.test(s.replace(/[٠-٩]/g,x=>String(x.charCodeAt(0)-0x660)).replace(/[۰-۹]/g,x=>String(x.charCodeAt(0)-0x6f0)));
export function validateProfile(d:ProfileDraft){
 if(!d.bio.trim()||d.bio.length>2000||d.organization!==null&&(d.organization.length>160||risky(d.organization))||risky(d.bio))throw Error('PROFILE_REVIEW_REQUIRED');
 if(d.links.length<1||d.links.length>12)throw Error('INVALID_PROFILE_LINK_COUNT');
 for(const l of d.links){const u=new URL(l);if(u.protocol!=='https:'||!allowedHosts.has(u.hostname)||u.username||u.password||u.port||!u.pathname||u.pathname==='/')throw Error('INVALID_PROFILE_LINK');}
 if(d.groupPhotoId!==null&&!/^[A-Za-z0-9_-]{1,100}$/.test(d.groupPhotoId))throw Error('INVALID_PHOTO_REF');
 return {bio:d.bio.trim(),organization:d.organization?.trim()??null,links:[...new Set(d.links)],groupPhotoId:d.groupPhotoId};
}
/** Allowlisted projection only, never publish directly. Human approval and every member's verified consent required. */
export async function publicProfileCandidate(db:Database,teamId:string){
 const r=(await db.query<{team_code:string;final_name:string|null;initial_name:string;code:string;bio:string;public_organization:string|null;links_json:string;group_photo_id:string|null;revision:number;season_id:string}>(stmt(`SELECT t.team_code,t.final_name,t.initial_name,c.code,p.bio,p.public_organization,p.links_json,p.group_photo_id,p.revision,t.season_id
  FROM team t JOIN category c ON c.id=t.category_id AND c.season_id=t.season_id JOIN team_profile p ON p.team_id=t.id AND p.season_id=t.season_id
  WHERE t.id=? AND t.registration_status='ACCEPTED' AND p.review_state='APPROVED' AND p.revision=(SELECT MAX(x.revision) FROM team_profile x WHERE x.team_id=t.id)`,teamId)))[0];
 if(!r)return null;
 const roster=(await db.query<{id:string}>(stmt("SELECT id FROM roster_submission WHERE team_id=? AND season_id=? AND state='ACCEPTED'",teamId,r.season_id)))[0];
 if(!roster||!(await consentStatus(db,roster.id))?.publicationComplete)return null;
 let d:ProfileDraft;try{d=validateProfile({bio:r.bio,organization:r.public_organization,links:JSON.parse(r.links_json) as string[],groupPhotoId:r.group_photo_id})}catch{return null;}
 if(risky(r.final_name??r.initial_name))return null;
 if(d.groupPhotoId&&!(await db.query(stmt("SELECT id FROM file_ref WHERE id=? AND season_id=? AND classification='PUBLIC_APPROVED' AND mime IN('image/jpeg','image/png','image/webp')",d.groupPhotoId,r.season_id))).length)return null;
 // No file locators, names of minors, birth dates, phones, signatures, emails, contact information, or private IDs.
 return {teamCode:r.team_code,teamName:r.final_name??r.initial_name,category:r.code,bio:d.bio,organization:d.organization,links:d.links,publicPhotoId:d.groupPhotoId,profileRevision:r.revision};
}

type TeamScope={id:string;season_id:string;category_id:string};
async function teamScope(db:Database,id:string){return (await db.query<TeamScope>(stmt('SELECT id,season_id,category_id FROM team WHERE id=?',id)))[0]??null}
function guard(t:TeamScope,p:Principal,role:'REGISTRATION'|'SEASON_ADMIN',epoch:string,at:string,expected:number){
 const id=crypto.randomUUID();
 return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(
 SELECT 1 FROM team t JOIN authority_epoch e ON e.season_id=t.season_id JOIN role_assignment ra ON ra.season_id=t.season_id AND ra.user_id=?
 JOIN session s ON s.id=? AND s.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id
 WHERE t.id=? AND t.season_id=? AND t.category_id=? AND e.id=? AND e.state='ACTIVE' AND ra.role_code=? AND ra.state='ACTIVE'
 AND ra.task_id IS NULL AND (ra.category_id IS NULL OR ra.category_id=t.category_id) AND (ra.valid_until IS NULL OR ra.valid_until>?)
 AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE' AND COALESCE((SELECT MAX(revision) FROM team_profile WHERE team_id=t.id),0)=?) THEN 1 ELSE 0 END`,
 id,p.userId,p.sessionId,t.id,t.season_id,t.category_id,epoch,role,at,at,expected),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
export async function saveProfileDraft(db:Database,p:Principal,input:{teamId:string;epochId:string;expectedRevision:number;draft:ProfileDraft},now=new Date()){
 const t=await teamScope(db,input.teamId);if(!t||!await permits(db,p,'registration.write',{seasonId:t.season_id,categoryId:t.category_id},now))throw Error('NOT_FOUND');
 const d=validateProfile(input.draft);
 if(d.groupPhotoId&&!(await db.query(stmt("SELECT id FROM file_ref WHERE id=? AND season_id=? AND mime IN('image/png','image/jpeg','image/webp')",d.groupPhotoId,t.season_id))).length)throw Error('INVALID_PHOTO');
 const id=crypto.randomUUID(),revision=input.expectedRevision+1,at=now.toISOString(),g=guard(t,p,'REGISTRATION',input.epochId,at,input.expectedRevision);
 await db.batch([g.begin,stmt('INSERT INTO team_profile(id,season_id,team_id,revision,bio,public_organization,links_json,group_photo_id,review_state,author_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,t.season_id,t.id,revision,d.bio,d.organization,JSON.stringify(d.links),d.groupPhotoId,'DRAFT',p.userId,at),await auditInsert({seasonId:t.season_id,epochId:input.epochId,actorId:p.userId,action:'PROFILE_DRAFT',targetKind:'TEAM',targetId:t.id,priorRevision:input.expectedRevision,newRevision:revision,reasonCode:'DRAFT_SAVED',at}),g.end]);
 return {id,revision};
}
/** A reviewed projection is not a publication. No external posting is performed. */
export async function approveProfileDraft(db:Database,p:Principal,input:{teamId:string;epochId:string;expectedRevision:number;humanReviewed:boolean},now=new Date()){
 const t=await teamScope(db,input.teamId);if(!t||!await permits(db,p,'season.configure',{seasonId:t.season_id,categoryId:t.category_id},now))throw Error('NOT_FOUND');
 if(!input.humanReviewed)throw Error('HUMAN_REVIEW_REQUIRED');
 const draft=(await db.query<{id:string;revision:number;review_state:string;author_id:string;bio:string;public_organization:string|null;links_json:string;group_photo_id:string|null}>(stmt('SELECT id,revision,review_state,author_id,bio,public_organization,links_json,group_photo_id FROM team_profile WHERE team_id=? AND season_id=? ORDER BY revision DESC LIMIT 1',t.id,t.season_id)))[0];
 if(!draft||draft.revision!==input.expectedRevision||draft.review_state!=='DRAFT'||draft.author_id===p.userId)throw Error('PROFILE_REVIEW_REQUIRED');
 validateProfile({bio:draft.bio,organization:draft.public_organization,links:JSON.parse(draft.links_json) as string[],groupPhotoId:draft.group_photo_id});
 if(draft.group_photo_id&&!(await db.query(stmt("SELECT id FROM file_ref WHERE id=? AND season_id=? AND classification='PUBLIC_APPROVED' AND mime IN('image/png','image/jpeg','image/webp')",draft.group_photo_id,t.season_id))).length)throw Error('PHOTO_NOT_APPROVED');
 const roster=(await db.query<{id:string}>(stmt("SELECT id FROM roster_submission WHERE team_id=? AND season_id=? AND state='ACCEPTED'",t.id,t.season_id)))[0];
 if(!roster||!(await consentStatus(db,roster.id))?.publicationComplete)throw Error('PUBLICATION_CONSENT_REQUIRED');
 const at=now.toISOString(),g=guard(t,p,'SEASON_ADMIN',input.epochId,at,draft.revision),cg=crypto.randomUUID();
 await db.batch([g.begin,consentGuard(roster.id,cg,true),stmt("UPDATE team_profile SET review_state='APPROVED',reviewer_id=? WHERE id=? AND review_state='DRAFT'",p.userId,draft.id),await auditInsert({seasonId:t.season_id,epochId:input.epochId,actorId:p.userId,action:'PROFILE_APPROVE',targetKind:'TEAM',targetId:t.id,priorRevision:draft.revision,newRevision:draft.revision,reasonCode:'HUMAN_REVIEW',at}),stmt('DELETE FROM write_guard WHERE id=?',cg),g.end]);
 return {profileId:draft.id,revision:draft.revision};
}
