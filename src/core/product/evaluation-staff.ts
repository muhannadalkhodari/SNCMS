import {stmt,type Database,type Statement} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';
import {auditInsert} from '../access/audit.ts';
import {sha256} from '../auth/crypto.ts';
import {components,selectedMaterial,type Component} from '../evaluation/material.ts';
type A='LOCAL'|'CLOUD';
async function context(db:Database,p:Principal,teamId:string,component:string,authority:A){
 if(!Object.hasOwn(components,component))throw Error('INVALID_COMPONENT');
 const season=await activeSeason(db),team=(await db.query<{id:string;category_id:string;registration_status:string;roster_status:string;code:string;name:string;rule_version_id:string}>(stmt(`SELECT t.id,t.category_id,t.registration_status,t.roster_status,t.team_code code,coalesce(t.final_name,t.initial_name) name,cr.rule_version_id FROM team t JOIN season_current_rule cr ON cr.season_id=t.season_id WHERE t.id=? AND t.season_id=?`,teamId,season.id)))[0];
 if(!team||!season.epoch_id||season.authority!==authority||!await permits(db,p,'season.configure',{seasonId:season.id,categoryId:team.category_id}))throw Error('NOT_FOUND');
 return {season,team,component:component as Component,department:components[component as Component]};
}
const staff=(db:Database,season:string)=>db.query<{id:string;name:string}>(stmt("SELECT u.id,sp.display_name name FROM staff_profile sp JOIN user_account u ON u.id=sp.user_id AND u.state='ACTIVE' WHERE sp.season_id=? AND sp.kind='JUDGE' ORDER BY sp.display_name",season));
export async function evaluationStaffTeams(db:Database,p:Principal,authority:A){
 const season=await activeSeason(db);if(season.authority!==authority)throw Error('NOT_FOUND');
 const cats=await db.query<{id:string;code:string;label:string}>(stmt('SELECT id,code,label FROM category WHERE season_id=? ORDER BY code',season.id)),allowed=[];for(const c of cats)if(await permits(db,p,'season.configure',{seasonId:season.id,categoryId:c.id}))allowed.push(c);
 if(!allowed.length)throw Error('NOT_FOUND');
 const teams=await db.query(stmt(`SELECT t.id,t.team_code code,coalesce(t.final_name,t.initial_name) name,c.code category,t.registration_status status,t.roster_status roster FROM team t JOIN category c ON c.id=t.category_id WHERE t.season_id=? AND t.category_id IN (${allowed.map(()=>'?').join(',')}) ORDER BY c.code,t.team_code LIMIT 500`,season.id,...allowed.map(c=>c.id)));
 return {categories:allowed,teams,people:await staff(db,season.id)};
}
async function snapshot(db:Database,p:Principal,teamId:string,component:string,authority:A){
 const x=await context(db,p,teamId,component,authority),{season,team,department}=x;
 // Count audited writes before the evidence/assignment reads; atomic batch verifies it again.
 const count=(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',season.id)))[0]!.n;
 const material=await selectedMaterial(db,season.id,team.id,team.rule_version_id,x.component);
 const args=[team.id,department,component,team.rule_version_id] as const;
 const tasks=await db.query<{id:string;user_id:string;name:string;kind:'JUDGE'|'CHIEF';submission_rev_id:string|null;submitted:number}>(stmt(`SELECT t.id,t.assigned_user_id user_id,coalesce(sp.display_name,u.login) name,x.kind,x.submission_rev_id,
 EXISTS(SELECT 1 FROM evaluation_card_rev v WHERE v.task_id=t.id) submitted
 FROM (SELECT task_id,submission_rev_id,'JUDGE' kind FROM evaluation_assignment WHERE team_id=? AND department=? AND component=? AND rule_version_id=? UNION ALL SELECT task_id,submission_rev_id,'CHIEF' FROM evaluation_chief_scope WHERE team_id=? AND department=? AND component=? AND rule_version_id=?) x
 JOIN scoped_task t ON t.id=x.task_id AND t.state='ACTIVE' JOIN user_account u ON u.id=t.assigned_user_id LEFT JOIN staff_profile sp ON sp.user_id=u.id AND sp.season_id=t.season_id ORDER BY t.id`,...args,...args));
 const approval=(await db.query<{id:string;revision:number;correction:number}>(stmt(`SELECT e.id,e.revision,EXISTS(SELECT 1 FROM evaluation_correction_request c WHERE c.prior_approval_id=e.id AND c.closed_at IS NULL) correction FROM evaluation_approval e WHERE team_id=? AND department=? AND component=? AND rule_version_id=? ORDER BY revision DESC LIMIT 1`,...args)))[0]??null;
 const eligible=team.registration_status==='ACCEPTED'&&team.roster_status==='LOCKED';
 const ready=eligible&&['AVAILABLE','DISCUSSION'].includes(material.state);
 const locked=approval?!approval.correction:tasks.some(t=>t.submitted);
 const revision=material.row?.id??null,digest=await sha256(JSON.stringify([team.id,team.rule_version_id,season.epoch_id,component,eligible,material.state,material.row?.verification_id,revision,tasks,approval]));
 return {...x,count,material,tasks,approval,ready,locked,digest};
}
export async function evaluationStaffDesk(db:Database,p:Principal,teamId:string,component:string,authority:A){
 const s=await snapshot(db,p,teamId,component,authority);
 return {team:{name:s.team.name,code:s.team.code},component:s.component,department:s.department,digest:s.digest,material:{state:s.material.state,number:s.material.row?.number??null,sourceAt:s.material.row?.source_at??null,deadline:s.material.row?.deadline_status??null},tasks:s.tasks.map(t=>({name:t.name,userId:t.user_id,kind:t.kind,submitted:!!t.submitted,current:t.submission_rev_id===(s.material.row?.id??null)})),approval:s.approval?{revision:s.approval.revision,correction:!!s.approval.correction}:null,eligible:s.team.registration_status==='ACCEPTED'&&s.team.roster_status==='LOCKED',canAssign:s.ready&&!s.locked};
}
export async function assignEvaluationStaff(db:Database,p:Principal,teamId:string,component:string,b:{digest:string;judges:string[];chief:string},authority:A,now=new Date()){
 const s=await snapshot(db,p,teamId,component,authority),{season,team,department}=s;
 if(!s.ready||s.locked||s.digest!==b.digest)throw Error('EVALUATION_ASSIGNMENT_REVIEW');
 if(!Array.isArray(b.judges)||!b.judges.length||b.judges.length>5||new Set([...b.judges,b.chief]).size!==b.judges.length+1)throw Error('INVALID_STAFF');
 const people=await staff(db,season.id),users=[...b.judges,b.chief];if(users.some(id=>!people.some(x=>x.id===id)))throw Error('INVALID_STAFF');
 const at=now.toISOString(),g=crypto.randomUUID(),rev=s.material.row?.id??null;
 const commands:Statement[]=[stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM team t JOIN season s ON s.id=t.season_id AND s.status='ACTIVE' JOIN season_current_rule cr ON cr.season_id=t.season_id JOIN authority_epoch e ON e.season_id=t.season_id JOIN role_assignment ra ON ra.season_id=t.season_id JOIN session ss ON ss.id=? AND ss.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id WHERE t.id=? AND t.category_id=? AND t.registration_status='ACCEPTED' AND t.roster_status='LOCKED' AND cr.rule_version_id=? AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND ra.user_id=? AND ra.role_code='SEASON_ADMIN' AND ra.state='ACTIVE' AND ra.task_id IS NULL AND (ra.category_id IS NULL OR ra.category_id=t.category_id) AND (ra.valid_until IS NULL OR ra.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE') AND (SELECT COUNT(*) FROM audit_event WHERE season_id=?)=? AND (SELECT COUNT(*) FROM staff_profile sp JOIN user_account u ON u.id=sp.user_id AND u.state='ACTIVE' WHERE sp.season_id=? AND sp.kind='JUDGE' AND u.id IN(${users.map(()=>'?').join(',')}))=? THEN 1 ELSE 0 END`,g,p.sessionId,team.id,team.category_id,team.rule_version_id,season.epoch_id,authority,p.userId,at,at,season.id,s.count,season.id,...users,users.length)];
 for(const t of s.tasks){commands.push(stmt("UPDATE role_assignment SET state='REVOKED' WHERE task_id=? AND state='ACTIVE'",t.id),stmt("UPDATE scoped_task SET state='REVOKED',revision=revision+1 WHERE id=? AND state='ACTIVE'",t.id))}
 for(const user of users){const task=crypto.randomUUID(),chief=user===b.chief;commands.push(stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',task,season.id,team.category_id,department,'ACTIVE',user,at),stmt('INSERT INTO '+(chief?'evaluation_chief_scope':'evaluation_assignment')+'(task_id,season_id,category_id,team_id,department,component,rule_version_id,submission_rev_id) VALUES(?,?,?,?,?,?,?,?)',task,season.id,team.category_id,team.id,department,component,team.rule_version_id,rev),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),user,chief?'COMPETITION_CHIEF':department+'_JUDGE',season.id,team.category_id,task,'ACTIVE',at,p.userId))}
 commands.push(await auditInsert({seasonId:season.id,epochId:season.epoch_id!,actorId:p.userId,action:'EVALUATION_STAFF_ASSIGNED',targetKind:'TEAM',targetId:team.id,priorRevision:null,newRevision:null,reasonCode:s.approval?.correction?'CORRECTION_REASSIGNED':'MANAGER_ASSIGNED',at}),stmt('DELETE FROM write_guard WHERE id=?',g));
 await db.batch(commands);return {state:'ASSIGNED'};
}
