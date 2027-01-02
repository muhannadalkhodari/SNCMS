import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {activeSeason} from '../season/active.ts';
import {permits} from '../access/policy.ts';
import {assignRoundStaff} from '../robotics/staff.ts';
import {persistDraw} from '../robotics/draw.ts';
import {auditInsert} from '../access/audit.ts';
type Authority='LOCAL'|'CLOUD';
type RoundContext={round_id:string;season_id:string;category_id:string;ordinal:number;arena:string;starts_at:string;attempt_id:string|null;attempt_state:string|null;attempt_revision:number|null;attempt_no:number|null;judge_mode:string|null;rule_version_id:string;epoch_id:string;layout_id:string|null;kind:string;round_state:string};
async function contextFor(db:Database,id:string){
 const season=await activeSeason(db);
 return (await db.query<RoundContext>(stmt(`SELECT r.id round_id,r.season_id,r.category_id,r.ordinal,r.kind,r.state round_state,vr.label arena,sl.starts_at,a.id attempt_id,a.state attempt_state,a.revision attempt_revision,a.attempt_no,a.judges_mode judge_mode,cr.rule_version_id,e.id epoch_id,json_extract(rv.config_json,'$.fieldLayoutId') layout_id
 FROM round r JOIN schedule_slot sl ON sl.id=r.schedule_slot_id AND sl.season_id=r.season_id JOIN schedule_proposal sp ON sp.id=sl.proposal_id AND sp.status='APPROVED' JOIN venue_resource vr ON vr.id=sl.resource_id JOIN season_current_rule cr ON cr.season_id=r.season_id AND cr.rule_version_id=sp.rule_version_id JOIN rule_version rv ON rv.id=cr.rule_version_id JOIN authority_epoch e ON e.season_id=r.season_id AND e.state='ACTIVE' LEFT JOIN round_attempt a ON a.round_id=r.id AND a.state<>'VOID' WHERE r.id=? AND r.season_id=? AND sl.state='ACTIVE'`,id,season.id)))[0];
}
async function chiefTask(db:Database,p:Principal,r:RoundContext){
 const links=await db.query<{id:string}>(stmt("SELECT t.id FROM round_task_link l JOIN scoped_task t ON t.id=l.task_id AND t.state='ACTIVE' AND t.assigned_user_id=? WHERE l.round_id=? AND l.season_id=? AND l.category_id=?",p.userId,r.round_id,r.season_id,r.category_id));
 for(const t of links)if(await permits(db,p,'robotics.approve',{seasonId:r.season_id,categoryId:r.category_id,taskId:t.id}))return t.id;
 return null;
}
const staffOptions=(db:Database,season:string)=>db.query<{id:string;name:string;kind:string}>(stmt("SELECT u.id,sp.display_name name,sp.kind FROM staff_profile sp JOIN user_account u ON u.id=sp.user_id AND u.state='ACTIVE' WHERE sp.season_id=? AND sp.kind IN('JUDGE','VOLUNTEER') ORDER BY sp.display_name",season));
export async function staffingDetails(db:Database,p:Principal,roundId:string){
 const r=await contextFor(db,roundId);if(!r)throw Error('NOT_FOUND');
 const manager=await permits(db,p,'season.configure',{seasonId:r.season_id,categoryId:r.category_id}),scheduler=await permits(db,p,'schedule.read',{seasonId:r.season_id,categoryId:r.category_id}),chief=await chiefTask(db,p,r);
 if(!manager&&!scheduler&&!chief)throw Error('NOT_FOUND');
 const roles=r.attempt_id?await db.query(stmt(`SELECT j.user_id id,coalesce(sp.display_name,u.login) name,j.role FROM round_judge_assignment j JOIN user_account u ON u.id=j.user_id LEFT JOIN staff_profile sp ON sp.user_id=j.user_id AND sp.season_id=j.season_id WHERE j.attempt_id=? AND j.state='ACTIVE' UNION ALL SELECT a.user_id id,coalesce(sp.display_name,u.login) name,'CAMERA' role FROM round_camera_assignment a JOIN user_account u ON u.id=a.user_id LEFT JOIN staff_profile sp ON sp.user_id=a.user_id AND sp.season_id=a.season_id WHERE a.attempt_id=? AND a.state='ACTIVE'`,r.attempt_id,r.attempt_id)):[];
 const prep=await db.query(stmt(`SELECT DISTINCT coalesce(sp.display_name,u.login) name,ra.role_code role FROM round_task_link l JOIN scoped_task t ON t.id=l.task_id AND t.state='ACTIVE' JOIN role_assignment ra ON ra.task_id=t.id AND ra.state='ACTIVE' JOIN user_account u ON u.id=ra.user_id LEFT JOIN staff_profile sp ON sp.user_id=u.id AND sp.season_id=l.season_id WHERE l.round_id=? AND ra.role_code IN('ROBOTICS_JUDGE','COMPETITION_CHIEF') AND NOT EXISTS(SELECT 1 FROM round_judge_assignment j WHERE j.task_id=l.task_id)`,r.round_id));
 const approved=r.attempt_id?(await db.query(stmt('SELECT id FROM round_approval WHERE attempt_id=? LIMIT 1',r.attempt_id))).length>0:false;
 return {chiefTaskId:chief,attemptNo:r.attempt_no,canRetry:!!chief&&!!r.attempt_id&&!approved&&r.judge_mode!=='UNASSIGNED',attemptId:r.attempt_id,roundId:r.round_id,ordinal:r.ordinal,arena:r.arena,startsAt:r.starts_at,state:r.attempt_state??r.round_state,revision:r.attempt_revision,mode:r.judge_mode,staff:roles,prep,canPrepare:manager&&!r.attempt_id&&!prep.length,canAssign:!!chief&&r.attempt_state==='PLANNED',options:manager||chief?await staffOptions(db,r.season_id):[]};
}
export async function prepareRoundStaff(db:Database,p:Principal,id:string,body:{judgeId:string;chiefId:string},authority:Authority,now=new Date()){
 const r=await contextFor(db,id),season=await activeSeason(db);if(!r||!await permits(db,p,'season.configure',{seasonId:r.season_id,categoryId:r.category_id},now)||season.authority!==authority||!season.epoch_id)throw Error('NOT_FOUND');
 const options=await staffOptions(db,r.season_id);if(body.judgeId===body.chiefId||![body.judgeId,body.chiefId].every(id=>options.some(x=>x.id===id&&x.kind==='JUDGE')))throw Error('INVALID_STAFF');
 const at=now.toISOString(),g=crypto.randomUUID();
 const commands=[stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM role_assignment ra JOIN session ss ON ss.id=? AND ss.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id JOIN authority_epoch e ON e.season_id=ra.season_id JOIN season s ON s.id=e.season_id WHERE ra.user_id=? AND ra.role_code='SEASON_ADMIN' AND ra.season_id=? AND ra.task_id IS NULL AND (ra.category_id IS NULL OR ra.category_id=?) AND ra.state='ACTIVE' AND (ra.valid_until IS NULL OR ra.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE' AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND s.status='ACTIVE') AND NOT EXISTS(SELECT 1 FROM round_attempt WHERE round_id=? AND state<>'VOID') AND NOT EXISTS(SELECT 1 FROM round_task_link l JOIN scoped_task t ON t.id=l.task_id WHERE l.round_id=? AND t.state='ACTIVE') AND EXISTS(SELECT 1 FROM round WHERE id=? AND state IN('PLANNED','READY')) THEN 1 ELSE 0 END`,g,p.sessionId,p.userId,r.season_id,r.category_id,at,at,r.epoch_id,authority,r.round_id,r.round_id,r.round_id)];
 for(const [user,role] of [[body.judgeId,'ROBOTICS_JUDGE'],[body.chiefId,'COMPETITION_CHIEF']] as const){const task=crypto.randomUUID();commands.push(stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',task,r.season_id,r.category_id,'ROBOTICS','ACTIVE',user,at),stmt('INSERT INTO round_task_link VALUES(?,?,?,?)',task,r.season_id,r.category_id,r.round_id),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),user,role,r.season_id,r.category_id,task,'ACTIVE',at,p.userId))}
 commands.push(await auditInsert({seasonId:r.season_id,epochId:r.epoch_id,actorId:p.userId,action:'ROUND_PREPARATION_ASSIGN',targetKind:'ROUND',targetId:r.round_id,priorRevision:null,newRevision:null,reasonCode:'MANAGER_ASSIGNED',at}),stmt('DELETE FROM write_guard WHERE id=?',g));
 await db.batch(commands);return {state:'PREPARATION_ASSIGNED'};
}
export async function drawForTask(db:Database,p:Principal,taskId:string,authority:Authority){
 const link=(await db.query<{round_id:string}>(stmt("SELECT l.round_id FROM round_task_link l JOIN scoped_task t ON t.id=l.task_id AND t.state='ACTIVE' AND t.assigned_user_id=? WHERE l.task_id=?",p.userId,taskId)))[0];
 if(!link)throw Error('NOT_FOUND');
 const r=await contextFor(db,link.round_id);if(!r||!r.layout_id||r.attempt_id)throw Error('DRAW_REVIEW_REQUIRED');
 return persistDraw(db,p,{roundId:r.round_id,taskId,epochId:r.epoch_id,layoutId:r.layout_id},authority);
}
export async function assignProductStaff(db:Database,p:Principal,roundId:string,body:{revision:number;mode:'SINGLE'|'DUAL';judgeA:string;judgeB:string|null;camera:string},authority:Authority){
 const r=await contextFor(db,roundId);if(!r||!r.attempt_id||r.attempt_state!=='PLANNED')throw Error('NOT_FOUND');
 const chief=await chiefTask(db,p,r);if(!chief)throw Error('NOT_FOUND');
 const options=await staffOptions(db,r.season_id),is=(id:string|null,kind:string)=>options.some(x=>x.id===id&&x.kind===kind);
 if(!is(body.judgeA,'JUDGE')||body.mode==='DUAL'&&!is(body.judgeB,'JUDGE')||!is(body.camera,'VOLUNTEER'))throw Error('INVALID_STAFF');
 return assignRoundStaff(db,p,{attemptId:r.attempt_id,chiefTaskId:chief,epochId:r.epoch_id,expectedRevision:body.revision,cameraUserId:body.camera,judges:body.mode==='SINGLE'?[{userId:body.judgeA,role:'SINGLE'}]:[{userId:body.judgeA,role:'A'},{userId:body.judgeB!,role:'B'}]},authority);
}
