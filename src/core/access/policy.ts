import type { Principal } from '../auth/service.ts';
import { stmt, type Database } from '../db/port.ts';
export const roles = {
  SYSTEM_ADMIN:['technical.configure','technical.operate'],
  SEASON_ADMIN:['season.configure','registration.review','finance.review','submission.review','inspection.read','attendance.read','schedule.read','score.read','appeal.review','result.approve','publication.approve','volunteer.manage','certificate.manage'],
  REGISTRATION:['registration.write','registration.read','finance.status','inspection.read'],
  FINANCE:['finance.write','finance.review','finance.status'],
  SCHEDULER:['schedule.write','schedule.read','submission.status','inspection.read'],
  RECEPTION:['attendance.write','attendance.read','consent.original'],
  DELIVERY:['submission.write','submission.read'],
  INSPECTOR:['inspection.write','inspection.read','submission.status'],
  ROBOTICS_JUDGE:['robotics.observe','robotics.submit','inspection.read','submission.status'],
  STATION:['station.observe'],
  RESEARCH_JUDGE:['research.submit','research.read'],
  SOCIAL_JUDGE:['social.submit','social.read'],
  COMPETITION_CHIEF:['submission.review','inspection.review','robotics.approve','research.approve','social.approve','appeal.review','result.review'],
  APPEALS_DESK:['appeal.write','appeal.read','score.announced'],
  PAPER_REVIEWER:['paper.review','paper.read'],
  RESULTS:['result.compute','result.read','score.read','appeal.decision'],
  PUBLISHER:['publication.publish','publication.read'],
  VOLUNTEER:['volunteer.task'],
  TEAM_REP:['team.read','team.submission','team.status']
} as const;
type Roles = keyof typeof roles;
export type Capability=(typeof roles)[Roles][number];
export type TaskKind='REGISTRATION'|'FINANCE'|'SCHEDULE'|'INSPECTION'|'ROBOTICS'|'STATION'|'RESEARCH'|'SOCIAL'|'APPEAL'|'PAPER'|'RESULTS'|'PUBLICATION'|'VOLUNTEER'|'TEAM';
export type ScopedTask={id:string;season_id:string;category_id:string;kind:TaskKind;state:string;assigned_user_id:string|null;revision:number};
interface Scope {seasonId:string;categoryId?:string;taskId?:string}
type RoleGrant={role_code:string;category_id:string|null;task_id:string|null};
const taskOnlyRoles=new Set<Roles>(['INSPECTOR','ROBOTICS_JUDGE','STATION','RESEARCH_JUDGE','SOCIAL_JUDGE','PAPER_REVIEWER','VOLUNTEER','TEAM_REP']);
function isRole(role:string):role is Roles{return Object.hasOwn(roles,role)}
/** Scope must be resolved by trusted server code from a persisted resource, never taken from a client's claimed season/category. */
export async function permits(db:Database,principal:Principal,capability:Capability,scope:Scope,now=new Date()){
  let scopedTask:ScopedTask|undefined;
  if(scope.taskId){
    const task=(await db.query<ScopedTask>(stmt('SELECT id,season_id,category_id,kind,state,assigned_user_id,revision FROM scoped_task WHERE id=?',scope.taskId)))[0];
    if(!task||task.season_id!==scope.seasonId||task.category_id!==scope.categoryId||task.state!=='ACTIVE')return false;
    scopedTask=task;
  }
  const grants=await db.query<RoleGrant>(stmt(`SELECT r.role_code,r.category_id,r.task_id FROM role_assignment r
      JOIN user_account u ON u.id=r.user_id
      JOIN session s ON s.user_id=u.id AND s.id=?
      WHERE r.user_id=? AND r.season_id=? AND r.state='ACTIVE' AND
      (r.valid_until IS NULL OR r.valid_until>?) AND u.state='ACTIVE'
      AND s.revoked_at IS NULL AND s.expires_at>?`,principal.sessionId,principal.userId,scope.seasonId,now.toISOString(),now.toISOString()));
  return grants.some(g=>{
    const role=g.role_code;if(!isRole(role))return false;
    if(!(roles[role] as readonly string[]).includes(capability))return false;
    if(g.category_id!==null&&g.category_id!==scope.categoryId)return false;
    if(g.task_id!==null&&g.task_id!==scope.taskId)return false;
    if(taskOnlyRoles.has(role)&&(!scope.taskId||g.task_id!==scope.taskId||scopedTask?.assigned_user_id!==principal.userId))return false;
    // Competition-chief authority must be tied to a specific persisted competition task, not a category-wide grant.
    if(role==='COMPETITION_CHIEF'){
      if(!g.category_id||!g.task_id||g.task_id!==scope.taskId||!scopedTask)return false;
      const expected:{[key:string]:TaskKind}={'robotics.approve':'ROBOTICS','research.approve':'RESEARCH','social.approve':'SOCIAL','inspection.review':'INSPECTION','appeal.review':'APPEAL','result.review':'RESULTS'};
      if(expected[capability]&&expected[capability]!==scopedTask.kind)return false;
    }
    return true;
  });
}
const viewCapability:Record<TaskKind,Capability>={
  REGISTRATION:'registration.read',FINANCE:'finance.status',SCHEDULE:'schedule.read',INSPECTION:'inspection.read',
  ROBOTICS:'robotics.submit',STATION:'station.observe',RESEARCH:'research.read',SOCIAL:'social.read',APPEAL:'appeal.read',
  PAPER:'paper.read',RESULTS:'result.read',PUBLICATION:'publication.read',VOLUNTEER:'volunteer.task',TEAM:'team.read'
};
export async function visibleTask(db:Database,principal:Principal,id:string):Promise<ScopedTask|null>{
  const task=(await db.query<ScopedTask>(stmt('SELECT id,season_id,category_id,kind,state,assigned_user_id,revision FROM scoped_task WHERE id=?',id)))[0];
  if(!task||task.state!=='ACTIVE'||!Object.hasOwn(viewCapability,task.kind))return null;
  if(task.assigned_user_id!==principal.userId)return null;
  const scope={seasonId:task.season_id,categoryId:task.category_id,taskId:task.id};
  return await permits(db,principal,viewCapability[task.kind],scope)||task.kind==='ROBOTICS'&&await permits(db,principal,'robotics.approve',scope)||task.kind==='RESEARCH'&&await permits(db,principal,'research.approve',scope)||task.kind==='SOCIAL'&&await permits(db,principal,'social.approve',scope)?task:null;
}
export async function listOwnTasks(db:Database,principal:Principal,seasonId:string){
  const candidates=await db.query<{id:string}>(stmt("SELECT id FROM scoped_task WHERE season_id=? AND assigned_user_id=? AND state='ACTIVE' ORDER BY id LIMIT 200",seasonId,principal.userId));
  const records=await Promise.all(candidates.map(r=>visibleTask(db,principal,r.id)));
  return records.filter((r):r is ScopedTask=>r!==null);
}
export function canApproveOther(authorId:string,principal:Principal){return authorId!==principal.userId}
