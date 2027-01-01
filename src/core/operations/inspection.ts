import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {latestValidSubmission} from './submissions.ts';
import {attendanceSummary} from './attendance.ts';
export interface Measurements{widthMm:number;lengthMm:number;heightMm:number;manualWireless:boolean;safeObserved:boolean}
export function inspect(measurements:Measurements,limitMm:number){
 if(!Number.isSafeInteger(limitMm)||limitMm<=0||![measurements.widthMm,measurements.lengthMm,measurements.heightMm].every(x=>Number.isSafeInteger(x)&&x>0)||typeof measurements.manualWireless!=='boolean'||typeof measurements.safeObserved!=='boolean')throw Error('INVALID_MEASUREMENTS');
 const reasons:string[]=[];
 if([measurements.widthMm,measurements.lengthMm,measurements.heightMm].some(x=>x>limitMm))reasons.push('SIZE_LIMIT');
 if(!measurements.manualWireless)reasons.push('MANUAL_WIRELESS_REQUIRED');
 if(!measurements.safeObserved)reasons.push('SAFETY_REVIEW');
 return {state:reasons.length?'FAIL' as const:'PASS' as const,reasons};
}
type Task={task_id:string;season_id:string;category_id:string;team_id:string;rule_version_id:string;assigned_user_id:string|null;config_json:string};
async function task(db:Database,id:string){
 return (await db.query<Task>(stmt(`SELECT a.task_id,a.season_id,a.category_id,a.team_id,r.rule_version_id,t.assigned_user_id,rv.config_json FROM inspection_assignment a JOIN scoped_task t ON t.id=a.task_id AND t.season_id=a.season_id AND t.category_id=a.category_id JOIN season_current_rule r ON r.season_id=a.season_id JOIN rule_version rv ON rv.id=r.rule_version_id AND rv.season_id=r.season_id WHERE a.task_id=? AND t.state='ACTIVE'`,id)))[0]??null;
}
async function record(db:Database,p:Principal,input:{taskId:string;epochId:string;expectedRevision:number;configDigest:string;measurements:Measurements|null;sizeLimitMm:number;reasonCode:string},authority:'LOCAL'|'CLOUD',now:Date){
 const t=await task(db,input.taskId);if(!t||t.assigned_user_id!==p.userId||!await permits(db,p,'inspection.write',{seasonId:t.season_id,categoryId:t.category_id,taskId:t.task_id},now))throw Error('NOT_FOUND');
 if(!/^[a-f0-9]{64}$/.test(input.configDigest))throw Error('INVALID_CONFIG_DIGEST');
 const previous=(await db.query<{revision:number;state:string}>(stmt('SELECT revision,state FROM inspection WHERE team_id=? AND season_id=? ORDER BY revision DESC LIMIT 1',t.team_id,t.season_id)))[0];
 if((previous?.revision??0)!==input.expectedRevision)throw Error('STALE_INSPECTION');
 if(!input.measurements&&previous?.state!=='PASS')throw Error('RECHECK_REQUIRES_PASS');
 const configured=(JSON.parse(t.config_json) as {robotMaxDimensionMm?:unknown}).robotMaxDimensionMm;
 if(input.measurements&&(typeof configured!=='number'||configured!==input.sizeLimitMm))throw Error('INSPECTION_RULE_CONFIG_REQUIRED');
 const assessment=input.measurements?inspect(input.measurements,input.sizeLimitMm):{state:'RECHECK_REQUIRED' as const,reasons:['MATERIAL_CHANGE']};
 const at=now.toISOString(),id=crypto.randomUUID(),revision=input.expectedRevision+1,g=crypto.randomUUID(),m=input.measurements;
 await db.batch([
 stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM inspection_assignment a JOIN scoped_task t ON t.id=a.task_id AND t.season_id=a.season_id AND t.category_id=a.category_id
 JOIN season_current_rule cr ON cr.season_id=a.season_id AND cr.rule_version_id=? JOIN authority_epoch e ON e.season_id=a.season_id
 JOIN role_assignment ra ON ra.season_id=a.season_id AND ra.user_id=? AND ra.task_id=t.id AND ra.category_id=t.category_id
 JOIN session s ON s.id=? AND s.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id
 WHERE a.task_id=? AND a.team_id=? AND t.state='ACTIVE' AND t.assigned_user_id=ra.user_id AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND ra.role_code='INSPECTOR' AND ra.state='ACTIVE'
 AND (ra.valid_until IS NULL OR ra.valid_until>?) AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE'
 AND COALESCE((SELECT MAX(revision) FROM inspection WHERE team_id=a.team_id),0)=?) THEN 1 ELSE 0 END`,g,t.rule_version_id,p.userId,p.sessionId,t.task_id,t.team_id,input.epochId,authority,at,at,input.expectedRevision),
 stmt('INSERT INTO inspection(id,season_id,team_id,task_id,revision,rule_version_id,config_digest,state,width_mm,length_mm,height_mm,manual_wireless,safe_observed,reason_code,inspector_id,checked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,t.season_id,t.team_id,t.task_id,revision,t.rule_version_id,input.configDigest,assessment.state,m?.widthMm??null,m?.lengthMm??null,m?.heightMm??null,m?+m.manualWireless:null,m?+m.safeObserved:null,input.reasonCode,p.userId,at),
 await auditInsert({seasonId:t.season_id,epochId:input.epochId,actorId:p.userId,action:'TECHNICAL_INSPECTION',targetKind:'TEAM',targetId:t.team_id,priorRevision:input.expectedRevision,newRevision:revision,reasonCode:input.reasonCode,at}),
 stmt('DELETE FROM write_guard WHERE id=?',g)]);
 return {id,revision,...assessment};
}
/** Trusted rule config supplies the folded starting envelope; 2027 fixture is 300 mm. */
export function recordInspection(db:Database,p:Principal,input:{taskId:string;epochId:string;expectedRevision:number;configDigest:string;measurements:Measurements;sizeLimitMm:number;reasonCode:string},authority:'LOCAL'|'CLOUD',now=new Date()){return record(db,p,input,authority,now)}
export function invalidateInspection(db:Database,p:Principal,input:{taskId:string;epochId:string;expectedRevision:number;configDigest:string},authority:'LOCAL'|'CLOUD',now=new Date()){return record(db,p,{...input,measurements:null,sizeLimitMm:300,reasonCode:'MATERIAL_CHANGE'},authority,now)}
/** This gate is required before any normal, support, tie-break or skills run. No custom exclusion or automatic override. */
export async function roundPrerequisites(db:Database,teamId:string,day:1|2,configDigest:string){
 const team=(await db.query<{season_id:string;rule_version_id:string}>(stmt('SELECT t.season_id,r.rule_version_id FROM team t JOIN season_current_rule r ON r.season_id=t.season_id WHERE t.id=?',teamId)))[0];
 if(!team)return {eligible:false,reasons:['TEAM_REVIEW_REQUIRED']};
 const inspection=(await db.query<{state:string;config_digest:string;rule_version_id:string}>(stmt('SELECT state,config_digest,rule_version_id FROM inspection WHERE team_id=? AND season_id=? ORDER BY revision DESC LIMIT 1',teamId,team.season_id)))[0];
 const engineering=(await db.query<{id:string}>(stmt("SELECT id FROM submission WHERE team_id=? AND season_id=? AND kind='ENGINEERING'",teamId,team.season_id)))[0];
 const valid=engineering?await latestValidSubmission(db,engineering.id):null;
 const attendance=await attendanceSummary(db,teamId,day);
 const reasons=[];
 if(!inspection||inspection.state!=='PASS'||inspection.config_digest!==configDigest||inspection.rule_version_id!==team.rule_version_id)reasons.push('INSPECTION_REQUIRED');
 if(!valid||valid.rule_version_id!==team.rule_version_id)reasons.push('ENGINEERING_REPORT_REQUIRED');
 if(attendance?.status!=='READY_FOR_INSPECTION')reasons.push('ATTENDANCE_REVIEW_REQUIRED');
 return {eligible:reasons.length===0,reasons};
}
