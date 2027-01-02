import {stmt,type Database,type Statement} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
type Attempt={id:string;round_id:string;season_id:string;category_id:string;epoch_id:string;state:string;revision:number;judges_mode:string;kind:string;starts_at:string;ends_at:string};
export function revokeAttemptStaffStatements(attemptId:string):Statement[]{
 return [
  stmt("UPDATE role_assignment SET state='REVOKED' WHERE task_id IN (SELECT task_id FROM round_judge_assignment WHERE attempt_id=? UNION SELECT task_id FROM round_camera_assignment WHERE attempt_id=?)",attemptId,attemptId),
  stmt("UPDATE scoped_task SET state='REVOKED',revision=revision+1 WHERE id IN (SELECT task_id FROM round_judge_assignment WHERE attempt_id=? UNION SELECT task_id FROM round_camera_assignment WHERE attempt_id=?)",attemptId,attemptId),
  stmt("UPDATE round_judge_assignment SET state='REVOKED' WHERE attempt_id=? AND state='ACTIVE'",attemptId),
  stmt("UPDATE round_camera_assignment SET state='REVOKED' WHERE attempt_id=? AND state='ACTIVE'",attemptId)
 ];
}
export type StaffInput={attemptId:string;chiefTaskId:string;epochId:string;expectedRevision:number;judges:{userId:string;role:'SINGLE'|'A'|'B'}[];cameraUserId:string};
export async function assignRoundStaff(db:Database,p:Principal,input:StaffInput,authority:'LOCAL'|'CLOUD',now=new Date()){
 const a=(await db.query<Attempt>(stmt('SELECT a.id,a.round_id,a.season_id,a.category_id,a.epoch_id,a.state,a.revision,a.judges_mode,r.kind,s.starts_at,s.ends_at FROM round_attempt a JOIN round r ON r.id=a.round_id AND r.season_id=a.season_id JOIN schedule_slot s ON s.id=r.schedule_slot_id AND s.season_id=r.season_id WHERE a.id=?',input.attemptId)))[0];
 if(!a||!(await db.query(stmt('SELECT task_id FROM round_task_link WHERE task_id=? AND round_id=? AND season_id=? AND category_id=?',input.chiefTaskId,a.round_id,a.season_id,a.category_id))).length||!await permits(db,p,'robotics.approve',{seasonId:a.season_id,categoryId:a.category_id,taskId:input.chiefTaskId},now))throw Error('NOT_FOUND');
 if(a.state!=='PLANNED'||a.epoch_id!==input.epochId||a.revision!==input.expectedRevision)throw Error('ATTEMPT_REASSIGNMENT_REVIEW');
 const mode=input.judges.length===1&&input.judges[0]?.role==='SINGLE'?'SINGLE':input.judges.length===2&&new Set(input.judges.map(j=>j.role)).size===2&&input.judges.every(j=>j.role==='A'||j.role==='B')?'DUAL':null;
 if(!mode||mode==='DUAL'&&a.kind==='SKILLS')throw Error('INVALID_JUDGE_MODE');
 const people=[...input.judges.map(j=>j.userId),input.cameraUserId];
 if(new Set(people).size!==people.length||people.includes(p.userId))throw Error('STAFF_ROLE_CONFLICT');
 const slots=await db.query<{id:string;slot:string}>(stmt('SELECT id,slot FROM round_slot WHERE round_id=?',a.round_id));
 if(mode==='DUAL'&&(!slots.some(s=>s.slot==='A')||!slots.some(s=>s.slot==='B'))||mode==='SINGLE'&&slots.length===0)throw Error('ROUND_SLOTS_REQUIRED');
 for(const id of people){
  if(!(await db.query(stmt("SELECT id FROM user_account WHERE id=? AND state='ACTIVE'",id))).length)throw Error('STAFF_NOT_ACTIVE');
  const conflicts=await db.query(stmt(`SELECT x.id FROM (
     SELECT id,attempt_id,user_id,state FROM round_judge_assignment UNION ALL SELECT id,attempt_id,user_id,state FROM round_camera_assignment
    ) x JOIN round_attempt other ON other.id=x.attempt_id JOIN round r ON r.id=other.round_id JOIN schedule_slot sl ON sl.id=r.schedule_slot_id
    WHERE x.user_id=? AND x.state='ACTIVE' AND other.state<>'VOID' AND other.id<>? AND sl.starts_at<? AND sl.ends_at>?`,id,a.id,a.ends_at,a.starts_at));
  if(conflicts.length)throw Error('STAFF_SCHEDULE_CONFLICT');
 }
 const at=now.toISOString(),g=crypto.randomUUID(),revision=a.revision+1;
 const commands:Statement[]=[stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(
 SELECT 1 FROM round_attempt a JOIN round_task_link l ON l.round_id=a.round_id AND l.season_id=a.season_id AND l.category_id=a.category_id JOIN scoped_task st ON st.id=l.task_id
 JOIN role_assignment r ON r.task_id=st.id AND r.season_id=a.season_id AND r.category_id=a.category_id AND r.user_id=?
 JOIN session s ON s.id=? AND s.user_id=r.user_id JOIN user_account u ON u.id=r.user_id JOIN authority_epoch e ON e.id=a.epoch_id AND e.season_id=a.season_id
 WHERE a.id=? AND a.state='PLANNED' AND a.revision=? AND a.epoch_id=? AND e.state='ACTIVE' AND e.authority=? AND st.id=? AND st.state='ACTIVE' AND r.role_code='COMPETITION_CHIEF' AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE') THEN 1 ELSE 0 END`,g,p.userId,p.sessionId,a.id,input.expectedRevision,input.epochId,authority,input.chiefTaskId,at,at),...revokeAttemptStaffStatements(a.id)];
 // Recheck staff clashes in the same batch (the preflight above is for explanatory errors).
 const taskIds:string[]=[];
 for(const person of people){
  const assertion=crypto.randomUUID();
  commands.push(stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM user_account WHERE id=? AND state='ACTIVE') AND NOT EXISTS(SELECT 1 FROM (
  SELECT attempt_id,user_id,state FROM round_judge_assignment UNION ALL SELECT attempt_id,user_id,state FROM round_camera_assignment) x JOIN round_attempt o ON o.id=x.attempt_id JOIN round r ON r.id=o.round_id JOIN schedule_slot s ON s.id=r.schedule_slot_id
  WHERE x.user_id=? AND x.state='ACTIVE' AND o.state<>'VOID' AND o.id<>? AND s.starts_at<? AND s.ends_at>?) AND NOT EXISTS(SELECT 1 FROM volunteer_assignment va JOIN volunteer_shift vs ON vs.id=va.shift_id JOIN scoped_task vt ON vt.id=va.task_id WHERE va.user_id=? AND vt.state='ACTIVE' AND vs.starts_at<? AND vs.ends_at>?) THEN 1 ELSE 0 END`,assertion,person,person,a.id,a.ends_at,a.starts_at,person,a.ends_at,a.starts_at),stmt('DELETE FROM write_guard WHERE id=?',assertion));
 }
 for(const j of input.judges){
  const taskId=crypto.randomUUID();taskIds.push(taskId);
  commands.push(stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',taskId,a.season_id,a.category_id,'ROBOTICS','ACTIVE',j.userId,at),stmt('INSERT INTO round_task_link(task_id,season_id,category_id,round_id) VALUES(?,?,?,?)',taskId,a.season_id,a.category_id,a.round_id),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),j.userId,'ROBOTICS_JUDGE',a.season_id,a.category_id,taskId,'ACTIVE',at,p.userId),stmt('INSERT INTO round_judge_assignment(id,season_id,category_id,attempt_id,task_id,user_id,role,allowed_round_slot_id,state,assigned_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),a.season_id,a.category_id,a.id,taskId,j.userId,j.role,j.role==='SINGLE'?null:slots.find(x=>x.slot===j.role)!.id,'ACTIVE',p.userId,at));
 }
 const cameraTask=crypto.randomUUID();
 commands.push(stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',cameraTask,a.season_id,a.category_id,'VOLUNTEER','ACTIVE',input.cameraUserId,at),stmt('INSERT INTO round_task_link(task_id,season_id,category_id,round_id) VALUES(?,?,?,?)',cameraTask,a.season_id,a.category_id,a.round_id),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),input.cameraUserId,'VOLUNTEER',a.season_id,a.category_id,cameraTask,'ACTIVE',at,p.userId),stmt('INSERT INTO round_camera_assignment(id,season_id,category_id,attempt_id,task_id,user_id,state,assigned_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),a.season_id,a.category_id,a.id,cameraTask,input.cameraUserId,'ACTIVE',p.userId,at),stmt('UPDATE round_attempt SET judges_mode=?,revision=? WHERE id=? AND revision=?',mode,revision,a.id,a.revision),await auditInsert({seasonId:a.season_id,epochId:input.epochId,actorId:p.userId,action:'ROUND_STAFF_ASSIGN',targetKind:'ROUND_ATTEMPT',targetId:a.id,priorRevision:a.revision,newRevision:revision,reasonCode:'STAFF_ASSIGNED',at}),stmt('DELETE FROM write_guard WHERE id=?',g));
 await db.batch(commands);
 return {mode,revision,judgeTaskIds:taskIds,cameraTaskId:cameraTask};
}
