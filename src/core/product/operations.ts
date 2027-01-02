import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';
import {attendanceSummary,recordAttendance,confirmOriginal} from '../operations/attendance.ts';
import {recordInspection} from '../operations/inspection.ts';
import {sha256} from '../auth/crypto.ts';
import {decryptPayload,type ImportKeys} from '../registration/crypto.ts';
import type {Capability} from '../access/policy.ts';
type Authority='LOCAL'|'CLOUD';
type Team={id:string;season_id:string;category_id:string;code:string;team_code:string;name:string;roster_status:string;registration_status:string};
async function team(db:Database,id:string){const season=await activeSeason(db);return (await db.query<Team>(stmt('SELECT t.id,t.season_id,t.category_id,c.code,t.team_code,coalesce(t.final_name,t.initial_name) name,t.roster_status,t.registration_status FROM team t JOIN category c ON c.id=t.category_id AND c.season_id=t.season_id WHERE t.id=? AND t.season_id=?',id,season.id)))[0]}
async function permitted(db:Database,p:Principal,t:Team,cap:Capability){return permits(db,p,cap,{seasonId:t.season_id,categoryId:t.category_id})}
export async function checkinTeams(db:Database,p:Principal,day:1|2){
 const season=await activeSeason(db),rows=await db.query<Team>(stmt('SELECT t.id,t.season_id,t.category_id,c.code,t.team_code,coalesce(t.final_name,t.initial_name) name,t.roster_status,t.registration_status FROM team t JOIN category c ON c.id=t.category_id AND c.season_id=t.season_id WHERE t.season_id=? ORDER BY team_code LIMIT 500',season.id));
 const teams=[];
 for(const t of rows){if(!await permitted(db,p,t,'attendance.read'))continue;const s=await attendanceSummary(db,t.id,day);teams.push({id:t.id,code:t.team_code,name:t.name,category:t.code,roster:t.roster_status,present:s?.present??null,pending:s?.pending??null,status:s?.status??'ROSTER_REVIEW_REQUIRED'})}
 if(!teams.length&&!(await permits(db,p,'attendance.read',{seasonId:season.id})))throw Error('NOT_FOUND');
 const timing=(await db.query<{event_day1:string|null;event_day2:string|null}>(stmt('SELECT event_day1,event_day2 FROM season WHERE id=?',season.id)))[0];
 return {teams,day,dates:timing};
}
export async function checkinDetail(db:Database,p:Principal,teamId:string,day:1|2,keys?:ImportKeys){
 const t=await team(db,teamId);if(!t||!await permitted(db,p,t,'attendance.read'))throw Error('NOT_FOUND');
 const lock=(await db.query<{id:string;submission_id:string}>(stmt("SELECT id,submission_id FROM roster_review WHERE team_id=? AND decision='LOCKED' ORDER BY revision DESC LIMIT 1",t.id)))[0];
 const writable=await permitted(db,p,t,'attendance.write'),canOriginal=await permitted(db,p,t,'consent.original');
 if(!lock||t.roster_status!=='LOCKED')return {name:t.name,code:t.team_code,category:t.code,roster:t.roster_status,members:[],writable:false,canOriginal:false,summary:null};
 const members=await db.query<{id:string;ordinal:number;encrypted_member:string}>(stmt('SELECT id,ordinal,encrypted_member FROM roster_member WHERE review_id=? AND team_id=? ORDER BY ordinal',lock.id,t.id));
 const supervisor=(await db.query<{id:string;encrypted_supervisor:string}>(stmt('SELECT id,encrypted_supervisor FROM supervisor_assignment WHERE review_id=? AND team_id=?',lock.id,t.id)))[0];
 const rows=await db.query<{subject_id:string;revision:number;state:string}>(stmt('SELECT a.subject_id,a.revision,a.state FROM attendance a WHERE a.team_id=? AND a.roster_review_id=? AND a.event_day=? AND a.revision=(SELECT MAX(x.revision) FROM attendance x WHERE x.team_id=a.team_id AND x.roster_review_id=a.roster_review_id AND x.event_day=a.event_day AND x.subject_kind=a.subject_kind AND x.subject_id=a.subject_id)',t.id,lock.id,day));
 const consent=await db.query<{member_ordinal:number;revision:number;original_checked:number}>(stmt('SELECT member_ordinal,revision,original_checked FROM consent_record c WHERE submission_id=? AND revision=(SELECT MAX(v.revision) FROM consent_record v WHERE v.submission_id=c.submission_id AND v.member_ordinal=c.member_ordinal)',lock.submission_id));
 const outline=async(id:string,ordinal:number,kind:'MEMBER'|'SUPERVISOR',encrypted:string)=>{
  const value=keys?await decryptPayload(keys,[t.season_id,t.id,lock.id,id].join(':'),encrypted) as {name?:unknown}:null;
  const previous=rows.find(x=>x.subject_id===id),original=consent.find(x=>x.member_ordinal===ordinal);
  return {id,ordinal,kind,name:typeof value?.name==='string'?value.name:kind==='MEMBER'?'العضو '+ordinal:'المشرف',state:previous?.state??'NOT_CHECKED',revision:previous?.revision??0,original:original?.original_checked===1,consentRevision:original?.revision??0};
 };
 const roster=await Promise.all(members.map(m=>outline(m.id,m.ordinal,'MEMBER',m.encrypted_member)));if(supervisor)roster.push(await outline(supervisor.id,0,'SUPERVISOR',supervisor.encrypted_supervisor));
 return {name:t.name,code:t.team_code,category:t.code,roster:t.roster_status,members:roster,writable:!!keys&&writable,canOriginal:!!keys&&canOriginal,summary:await attendanceSummary(db,t.id,day)};
}
export async function changeCheckin(db:Database,p:Principal,teamId:string,input:{day:1|2;id:string;kind:'MEMBER'|'SUPERVISOR';revision:number;state:'PRESENT'|'ABSENT'|'REVIEW_REQUIRED'},authority:Authority,keys?:ImportKeys){
 const season=await activeSeason(db);if(!keys||season.authority!==authority||!season.epoch_id||!await team(db,teamId))throw Error('NOT_FOUND');
 return recordAttendance(db,p,{teamId,day:input.day,subjectKind:input.kind,subjectId:input.id,expectedRevision:input.revision,state:input.state,checkType:input.revision===0?'IN_PERSON':'MANUAL_CORRECTION',reasonCode:'RECEPTION_CHECK',epochId:season.epoch_id},authority);
}
export async function changeOriginal(db:Database,p:Principal,teamId:string,input:{ordinal:number;revision:number;present:boolean},authority:Authority,keys?:ImportKeys){
 const season=await activeSeason(db);if(!keys||season.authority!==authority||!season.epoch_id||!await team(db,teamId))throw Error('NOT_FOUND');
 return confirmOriginal(db,p,{teamId,ordinal:input.ordinal,expectedRevision:input.revision,originalPresent:input.present,epochId:season.epoch_id},authority);
}
type InspectionScope={task_id:string;team_id:string;season_id:string;category_id:string;name:string;team_code:string;code:string;config_json:string};
async function inspectionScope(db:Database,p:Principal,id:string){
 const s=await activeSeason(db),a=(await db.query<InspectionScope>(stmt(`SELECT a.task_id,a.team_id,a.season_id,a.category_id,coalesce(t.final_name,t.initial_name) name,t.team_code,c.code,rv.config_json
 FROM inspection_assignment a JOIN team t ON t.id=a.team_id AND t.season_id=a.season_id JOIN category c ON c.id=a.category_id JOIN scoped_task st ON st.id=a.task_id AND st.state='ACTIVE' AND st.assigned_user_id=? JOIN season_current_rule cr ON cr.season_id=a.season_id JOIN rule_version rv ON rv.id=cr.rule_version_id WHERE a.task_id=? AND a.season_id=?`,p.userId,id,s.id)))[0];
 if(!a||!await permits(db,p,'inspection.write',{seasonId:a.season_id,categoryId:a.category_id,taskId:id}))throw Error('NOT_FOUND');
 return {a,s};
}
export async function inspectionDetail(db:Database,p:Principal,id:string){
 const {a}=await inspectionScope(db,p,id);
 const past=(await db.query(stmt('SELECT revision,state,width_mm,length_mm,height_mm,manual_wireless,safe_observed,checked_at FROM inspection WHERE team_id=? ORDER BY revision DESC LIMIT 1',a.team_id)))[0]??null;
 return {name:a.name,code:a.team_code,category:a.code,limit:JSON.parse(a.config_json).robotMaxDimensionMm,previous:past};
}
export async function changeInspection(db:Database,p:Principal,id:string,body:{revision:number;widthMm:number;lengthMm:number;heightMm:number;manualWireless:boolean;safeObserved:boolean},authority:Authority){
 const {a,s}=await inspectionScope(db,p,id);if(!s.epoch_id||s.authority!==authority)throw Error('NOT_FOUND');
 const limit=JSON.parse(a.config_json).robotMaxDimensionMm;if(!Number.isInteger(limit)||limit<=0)throw Error('RULE_REQUIRED');
 return recordInspection(db,p,{taskId:id,epochId:s.epoch_id,expectedRevision:body.revision,configDigest:await sha256(a.config_json),sizeLimitMm:limit,measurements:{widthMm:body.widthMm,lengthMm:body.lengthMm,heightMm:body.heightMm,manualWireless:body.manualWireless,safeObserved:body.safeObserved},reasonCode:'FIELD_CHECK'},authority);
}
