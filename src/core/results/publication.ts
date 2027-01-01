import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {sha256} from '../auth/crypto.ts';
import {auditInsert} from '../access/audit.ts';
import type {PhaseScope} from '../evaluation/phases.ts';
import {collectResults} from './snapshot.ts';
import {tracks} from './awards.ts';
type Authority='LOCAL'|'CLOUD';
type PublicTeam={teamCode:string;teamName:string;robotics:string|null;research:string|null;social:string|null;overall:string|null;complete:boolean;ranks:Record<string,number|null>};
export interface PublicProjection {category:'SCHOOL'|'UNI';teams:PublicTeam[];awards:{teamCode:string;teamName:string;track:string;place:number}[];camp:{teamCode:string;teamName:string;basis:string}[]}
const obj=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('INVALID_PROJECTION');return v as Record<string,unknown>};
const name=(x:unknown,limit:number)=>{if(typeof x!=='string'||!x.trim()||x.length>limit||/[\u0000-\u001f\u007f]/.test(x))throw Error('INVALID_PUBLIC_TEXT');return x};
const score=(x:unknown)=>{if(x===null)return null;if(typeof x!=='string'||!/^\d{1,3}\.\d{2}$/.test(x)||Number(x)>100)throw Error('INVALID_SCORE');return x};
const list=(x:unknown):unknown[]=>{if(!Array.isArray(x)||x.length>10000)throw Error('INVALID_PROJECTION');return x};
const member=(x:Record<string,unknown>)=>({teamCode:name(x.teamCode,80),teamName:name(x.teamName,160)});
/** Rebuild an allowlisted view. Never send source, internal IDs, contacts, evidence, role or consent fields. */
export function publicProjection(raw:unknown):PublicProjection{
 const x=obj(raw);if(x.category!=='SCHOOL'&&x.category!=='UNI')throw Error('INVALID_CATEGORY');
 const teams=list(x.teams).map(value=>{const t=obj(value),r=obj(t.ranks);if(typeof t.complete!=='boolean')throw Error('INVALID_COMPLETION');
  return {...member(t),robotics:score(t.robotics),research:score(t.research),social:score(t.social),overall:score(t.overall),complete:t.complete,ranks:Object.fromEntries(tracks.map(k=>{const rank=r[k];if(rank!==null&&(!Number.isSafeInteger(rank)||Number(rank)<1))throw Error('INVALID_RANK');return [k,rank as number|null]}))};});
 const teamsByCode=new Map(teams.map(t=>[t.teamCode,t.teamName]));if(teamsByCode.size!==teams.length)throw Error('DUPLICATE_PUBLIC_TEAM');
 const checked=(v:unknown)=>{const t=obj(v),m=member(t);if(teamsByCode.get(m.teamCode)!==m.teamName)throw Error('PUBLIC_TEAM_SCOPE');return {t,m}};
 const awards=list(x.awards).map(v=>{const {t,m}=checked(v);if(!tracks.includes(t.track as typeof tracks[number])||!Number.isInteger(t.place)||Number(t.place)<1||Number(t.place)>3)throw Error('INVALID_AWARD');return {...m,track:String(t.track),place:Number(t.place)}});
 const camp=list(x.camp).map(v=>{const {t,m}=checked(v);if(![...tracks,'EXCELLENCE','COMMITTEE_EXTRA'].includes(String(t.basis)))throw Error('INVALID_SEAT');return {...m,basis:String(t.basis)}});
 if(new Set(camp.map(t=>t.teamCode)).size!==camp.length)throw Error('DUPLICATE_CAMP_TEAM');
 return {category:x.category,teams,awards,camp};
}
export async function stageSyntheticPublication(db:Database,p:Principal,s:PhaseScope,authority:Authority,approvalId:string,explicitSyntheticOnly:boolean,now=new Date()){
 if(explicitSyntheticOnly!==true||!await permits(db,p,'publication.publish',{seasonId:s.seasonId,categoryId:s.categoryId},now))throw Error('NOT_FOUND');
 const row=(await db.query<{id:string;revision:number;input_digest:string;projection_json:string;approved_by:string}>(stmt(`SELECT n.id,n.revision,n.input_digest,n.projection_json,a.approved_by FROM result_snapshot n JOIN result_approval a ON a.snapshot_id=n.id JOIN result_closure c ON c.approval_id=a.id WHERE a.id=? AND n.season_id=? AND n.category_id=? AND n.rule_version_id=? AND n.epoch_id=? AND n.revision=(SELECT MAX(x.revision) FROM result_snapshot x WHERE x.season_id=n.season_id AND x.category_id=n.category_id)`,approvalId,s.seasonId,s.categoryId,s.ruleVersionId,s.epochId)))[0];
 if(!row||row.approved_by===p.userId)throw Error('APPROVAL_REQUIRED');
 const current=await collectResults(db,s,authority,now);if(current.digest!==row.input_digest||current.review.length)throw Error('STALE_RESULT_INPUT');
 const projection=publicProjection(JSON.parse(row.projection_json)),digest=await sha256(JSON.stringify(projection)),at=now.toISOString(),id=crypto.randomUUID(),g=crypto.randomUUID();
 await db.batch([stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM authority_epoch e JOIN season_current_rule cr ON cr.season_id=e.season_id JOIN role_assignment r ON r.season_id=e.season_id JOIN session ss ON ss.user_id=r.user_id AND ss.id=? JOIN user_account u ON u.id=r.user_id WHERE e.id=? AND e.authority=? AND e.state='ACTIVE' AND cr.rule_version_id=? AND r.user_id=? AND r.role_code='PUBLISHER' AND r.task_id IS NULL AND r.state='ACTIVE' AND (r.category_id IS NULL OR r.category_id=?) AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE') AND (SELECT COUNT(*) FROM audit_event WHERE season_id=?)=? AND (SELECT MAX(revision) FROM result_snapshot WHERE season_id=? AND category_id=?)=? THEN 1 ELSE 0 END`,g,p.sessionId,s.epochId,authority,s.ruleVersionId,p.userId,s.categoryId,at,at,s.seasonId,current.auditCount,s.seasonId,s.categoryId,row.revision),
 stmt('INSERT INTO result_publication VALUES(?,?,?,?,?,?,?,1)',id,row.id,approvalId,digest,JSON.stringify(projection),p.userId,at),await auditInsert({seasonId:s.seasonId,epochId:s.epochId,actorId:p.userId,action:'SYNTHETIC_RESULT_STAGED',targetKind:'CATEGORY',targetId:s.categoryId,priorRevision:row.revision,newRevision:row.revision,reasonCode:'SYNTHETIC_ONLY',at}),stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,digest,revision:row.revision,updatedAt:at,projection,syntheticOnly:true};
}
type ReleasedView={revision:number;updatedAt:string;projection:PublicProjection;syntheticOnly:true};
const releaseCache=new WeakMap<Database,Map<string,{id:string;digest:string;view:ReleasedView}>>();
export async function readPublicResult(db:Database,seasonId:string,categoryId:string){
 const r=(await db.query<{id:string;revision:number;staged_at:string;release_digest:string}>(stmt('SELECT p.id,n.revision,p.staged_at,p.release_digest FROM result_publication p JOIN result_snapshot n ON n.id=p.snapshot_id JOIN result_approval a ON a.id=p.approval_id AND a.snapshot_id=n.id JOIN result_closure c ON c.approval_id=a.id WHERE n.season_id=? AND n.category_id=? AND p.synthetic_only=1 ORDER BY n.revision DESC LIMIT 1',seasonId,categoryId)))[0];if(!r)return null;
 let cache=releaseCache.get(db);if(!cache){cache=new Map();releaseCache.set(db,cache)}const key=JSON.stringify([seasonId,categoryId]),found=cache.get(key);if(found?.id===r.id&&found.digest===r.release_digest)return found.view;
 const row=(await db.query<{projection_json:string}>(stmt('SELECT projection_json FROM result_publication WHERE id=?',r.id)))[0];if(!row)throw Error('PUBLICATION_INTEGRITY');
 const projection=publicProjection(JSON.parse(row.projection_json));if(await sha256(JSON.stringify(projection))!==r.release_digest)throw Error('PUBLICATION_INTEGRITY');
 const view:ReleasedView={revision:r.revision,updatedAt:r.staged_at,projection,syntheticOnly:true};if(cache.size>=100)cache.delete(cache.keys().next().value!);cache.set(key,{id:r.id,digest:r.release_digest,view});return view;
}
export async function readArena(db:Database,seasonId:string,categoryId:string){
 const row=(await db.query<{revision:number;ordinal:number;announced_at:string;projection_json:string}>(stmt('SELECT n.revision,r.ordinal,n.announced_at,n.projection_json FROM round_announcement n JOIN round_attempt a ON a.id=n.attempt_id JOIN round r ON r.id=a.round_id JOIN round_approval p ON p.id=n.approval_id AND p.attempt_id=a.id WHERE a.season_id=? AND a.category_id=? ORDER BY n.announced_at DESC,n.revision DESC LIMIT 1',seasonId,categoryId)))[0];if(!row)return null;
 const teams=list(JSON.parse(row.projection_json)).map(v=>{const x=obj(v);if(typeof x.score!=='number'||!Number.isSafeInteger(x.score)||x.score<0||x.score>250)throw Error('SCORE_INVALID');return {teamCode:name(x.team_code,80),score:x.score}});
 return {ordinal:row.ordinal,revision:row.revision,updatedAt:row.announced_at,teams,syntheticOnly:true};
}
