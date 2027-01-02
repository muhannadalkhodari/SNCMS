import {stmt,type Database} from '../db/port.ts';import type {Principal} from '../auth/service.ts';import {permits} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';import {collectResults,stageResults,approveResults,closeResults} from '../results/snapshot.ts';import {stageSyntheticPublication,readPublicResult,publicProjection} from '../results/publication.ts';import {readSkills} from '../robotics/skills.ts';
type Authority='LOCAL'|'CLOUD';
async function scope(db:Database,code:string,authority?:Authority){if(!['SCHOOL','UNI'].includes(code))throw Error('NOT_FOUND');const s=await activeSeason(db);const c=(await db.query<{category_id:string;rule_version_id:string}>(stmt('SELECT c.id category_id,r.rule_version_id FROM category c JOIN season_current_rule r ON r.season_id=c.season_id WHERE c.season_id=? AND c.code=?',s.id,code)))[0];if(!c||!s.epoch_id||authority&&s.authority!==authority)throw Error('NOT_FOUND');return {seasonId:s.id,categoryId:c.category_id,ruleVersionId:c.rule_version_id,epochId:s.epoch_id}}
export async function resultsDesk(db:Database,p:Principal,code:string,authority:Authority){
 const s=await scope(db,code,authority),permissions={compute:await permits(db,p,'result.compute',s),approve:await permits(db,p,'result.approve',s),publish:await permits(db,p,'publication.publish',s)};
 if(!Object.values(permissions).some(Boolean)&&!await permits(db,p,'score.read',s))throw Error('NOT_FOUND');
 const current=await collectResults(db,s,authority);
 const head=(await db.query<{id:string;revision:number;input_digest:string;review_json:string;projection_json:string;created_by:string}>(stmt('SELECT id,revision,input_digest,review_json,projection_json,created_by FROM result_snapshot WHERE season_id=? AND category_id=? ORDER BY revision DESC LIMIT 1',s.seasonId,s.categoryId)))[0];
 const approved=head?(await db.query<{id:string}>(stmt('SELECT id FROM result_approval WHERE snapshot_id=?',head.id)))[0]:null;
 const closed=approved?(await db.query(stmt('SELECT id FROM result_closure WHERE approval_id=?',approved.id)))[0]:null;
 const published=approved?(await db.query(stmt('SELECT id FROM result_publication WHERE approval_id=?',approved.id)))[0]:null;
 // No internal manifest, source IDs or participant records leave this service.
 return {category:code,permissions,projection:current.projection,review:current.review,head:head?{revision:head.revision,review:JSON.parse(head.review_json),current:current.digest===head.input_digest,createdBySelf:head.created_by===p.userId,approved:!!approved,closed:!!closed,published:!!published}:null};
}
export async function resultsAction(db:Database,p:Principal,code:string,action:string,revision:number,privacyReviewed:boolean,authority:Authority){
 const s=await scope(db,code,authority);
 if(action==='stage')return stageResults(db,p,s,authority,revision);
 const head=(await db.query<{id:string;revision:number;input_digest:string}>(stmt('SELECT id,revision,input_digest FROM result_snapshot WHERE season_id=? AND category_id=? ORDER BY revision DESC LIMIT 1',s.seasonId,s.categoryId)))[0];
 if(!head||head.revision!==revision)throw Error('STALE_SNAPSHOT');
 if(action==='approve')return approveResults(db,p,s,authority,{snapshotId:head.id,digest:head.input_digest,privacyReviewed,privacyRef:'REVIEWED_BY_MANAGER',reasonCode:'MANAGER_APPROVAL'});
 const approval=(await db.query<{id:string}>(stmt('SELECT id FROM result_approval WHERE snapshot_id=?',head.id)))[0];if(!approval)throw Error('NOT_FOUND');
 if(action==='close')return closeResults(db,p,s,authority,approval.id,'EVENT_CLOSURE');
 if(action==='publish')return stageSyntheticPublication(db,p,s,authority,approval.id,true);
 throw Error('NOT_FOUND');
}
export async function publicActiveResults(db:Database,code:string){const s=await scope(db,code);const release=await readPublicResult(db,s.seasonId,s.categoryId);return release?{revision:release.revision,updatedAt:release.updatedAt,projection:publicProjection(release.projection),syntheticOnly:true}:null}
export async function productSkills(db:Database,p:Principal,code:string,authority:Authority){
 const s=await scope(db,code,authority),ranking=await readSkills(db,p,s,authority),teams=await db.query<{id:string;name:string}>(stmt('SELECT id,coalesce(final_name,initial_name) name FROM team WHERE season_id=? AND category_id=?',s.seasonId,s.categoryId));
 return {category:ranking.category,honoraryOnly:true,rows:ranking.rows.map(x=>({teamCode:x.teamCode,teamName:teams.find(t=>t.id===x.teamId)?.name??x.teamCode,best:x.best,other:x.other,rank:x.rank,played:x.played,reason:x.reason}))};
}
