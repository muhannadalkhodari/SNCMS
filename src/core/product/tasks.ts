import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {roles,type Capability,type TaskKind} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';
const required:Record<TaskKind,Capability>={REGISTRATION:'registration.read',FINANCE:'finance.status',SCHEDULE:'schedule.read',INSPECTION:'inspection.read',ROBOTICS:'robotics.submit',STATION:'station.observe',RESEARCH:'research.read',SOCIAL:'social.read',APPEAL:'appeal.read',PAPER:'paper.read',RESULTS:'result.read',PUBLICATION:'publication.read',VOLUNTEER:'volunteer.task',TEAM:'team.read'};
const specific=new Set(['INSPECTOR','ROBOTICS_JUDGE','STATION','RESEARCH_JUDGE','SOCIAL_JUDGE','PAPER_REVIEWER','VOLUNTEER','TEAM_REP','COMPETITION_CHIEF']);
const allowed=Object.entries(required).map(([kind,cap])=>{
 const codes=Object.entries(roles).filter(([,caps])=>(caps as readonly string[]).includes(cap)).map(([r])=>r);
 if(['ROBOTICS','RESEARCH','SOCIAL'].includes(kind))codes.push('COMPETITION_CHIEF');
 return "(t.kind='"+kind+"' AND g.role_code IN ("+codes.map(x=>"'"+x+"'").join(',')+"))";
}).join(' OR ');
const scopedRoles=[...specific].map(x=>"'"+x+"'").join(',');
/** Active authenticated session and exact grant checks in a bounded joined query. Avoid N+1 D1 queries. */
export async function productTasks(db:Database,p:Principal,kind:string,now=new Date()){
 if(kind&&!Object.hasOwn(required,kind))throw Error('INVALID_KIND');
 const season=await activeSeason(db),at=now.toISOString();
 type Row={id:string;kind:string;revision:number;round_id:string|null;ordinal:number|null;starts_at:string|null;arena:string|null;round_state:string|null;category:string;teams:string|null;attempt_state:string|null;department:string|null;component:string|null;eval_code:string|null;eval_name:string|null;inspection_name:string|null;inspection_code:string|null;chief:number;assigned:number;paper_role:string|null;print_revision:number|null;volunteer_label:string|null;volunteer_start:string|null;camera:number};
 const rows=await db.query<Row>(stmt(`SELECT t.id,t.kind,t.revision,r.id round_id,r.ordinal,sl.starts_at,vr.label arena,r.state round_state,cat.code category,
 (SELECT group_concat(coalesce(tt.final_name,tt.initial_name),' / ') FROM round_slot rs JOIN team tt ON tt.id=rs.team_id WHERE rs.round_id=r.id) teams,attempt.state attempt_state,
 coalesce(ea.department,ec.department) department,coalesce(ea.component,ec.component) component,et.team_code eval_code,coalesce(et.final_name,et.initial_name) eval_name,
 pj.role paper_role,pm.print_revision,va.task_label volunteer_label,vs.starts_at volunteer_start,EXISTS(SELECT 1 FROM round_camera_assignment ca WHERE ca.task_id=t.id AND ca.state='ACTIVE') camera,it.team_code inspection_code,coalesce(it.final_name,it.initial_name) inspection_name,
 EXISTS(SELECT 1 FROM role_assignment rr WHERE rr.user_id=t.assigned_user_id AND rr.task_id=t.id AND rr.season_id=t.season_id AND rr.category_id=t.category_id AND rr.role_code='COMPETITION_CHIEF' AND rr.state='ACTIVE' AND (rr.valid_until IS NULL OR rr.valid_until>?)) chief,
 EXISTS(SELECT 1 FROM round_judge_assignment j WHERE j.task_id=t.id AND j.state='ACTIVE') assigned
 FROM scoped_task t JOIN category cat ON cat.id=t.category_id AND cat.season_id=t.season_id JOIN user_account u ON u.id=t.assigned_user_id AND u.state='ACTIVE' JOIN session ss ON ss.user_id=u.id AND ss.id=? AND ss.revoked_at IS NULL AND ss.expires_at>?
 LEFT JOIN round_task_link link ON link.task_id=t.id LEFT JOIN paper_review_scope pq ON pq.task_id=t.id LEFT JOIN paper_manifest pm ON pm.id=pq.manifest_id LEFT JOIN round_judge_assignment pj ON pj.id=pm.assignment_id LEFT JOIN round_attempt pa ON pa.id=pm.attempt_id LEFT JOIN round r ON r.id=coalesce(link.round_id,pa.round_id) LEFT JOIN schedule_slot sl ON sl.id=r.schedule_slot_id LEFT JOIN venue_resource vr ON vr.id=sl.resource_id LEFT JOIN round_attempt attempt ON attempt.round_id=r.id AND attempt.state<>'VOID'
 LEFT JOIN evaluation_assignment ea ON ea.task_id=t.id LEFT JOIN evaluation_chief_scope ec ON ec.task_id=t.id LEFT JOIN team et ON et.id=coalesce(ea.team_id,ec.team_id) AND et.season_id=t.season_id
 LEFT JOIN volunteer_assignment va ON va.task_id=t.id LEFT JOIN volunteer_shift vs ON vs.id=va.shift_id
 LEFT JOIN inspection_assignment ia ON ia.task_id=t.id LEFT JOIN team it ON it.id=ia.team_id AND it.season_id=t.season_id
 WHERE t.season_id=? AND t.assigned_user_id=? AND t.state='ACTIVE' AND (t.kind<>'PAPER' OR pm.print_revision=(SELECT MAX(x.print_revision) FROM paper_manifest x WHERE x.assignment_id=pm.assignment_id) AND pa.state<>'VOID' AND pj.state='ACTIVE') AND (?='' OR t.kind=?) AND EXISTS(SELECT 1 FROM role_assignment g WHERE g.season_id=t.season_id AND g.user_id=t.assigned_user_id AND g.state='ACTIVE' AND (g.valid_until IS NULL OR g.valid_until>?) AND (g.category_id IS NULL OR g.category_id=t.category_id) AND (g.task_id IS NULL OR g.task_id=t.id) AND (g.role_code NOT IN (${scopedRoles}) OR g.task_id=t.id AND g.category_id=t.category_id) AND (${allowed})) ORDER BY coalesce(sl.starts_at,vs.starts_at,''),t.id LIMIT 501`,at,p.sessionId,at,season.id,p.userId,kind,kind,at));
 if(rows.length>500)throw Error('FILTER_REQUIRED');
 return rows.map(t=>({id:t.id,kind:t.kind,revision:t.revision,match:t.round_id?{round_id:t.round_id,ordinal:t.ordinal,starts_at:t.starts_at,arena:t.arena,state:t.round_state,category:t.category,teams:t.teams,attempt:t.attempt_state}:null,
 volunteer:t.volunteer_label?{label:t.volunteer_label,startsAt:t.volunteer_start,camera:false}:t.camera?{label:'تصوير الجولة',startsAt:t.starts_at,camera:true}:null,paper:t.paper_role?{role:t.paper_role,printRevision:t.print_revision}:null,evaluation:t.department?{department:t.department,component:t.component,team_code:t.eval_code,team_name:t.eval_name,category:t.category}:null,inspection:t.inspection_code?{team_name:t.inspection_name,team_code:t.inspection_code,category:t.category}:null,
 action:t.kind!=='ROBOTICS'?null:t.chief?t.attempt_state==='ENDED'?'CHIEF':'STAFF':t.assigned?'JUDGE':t.attempt_state?'PREPARED':'DRAW'}));
}
