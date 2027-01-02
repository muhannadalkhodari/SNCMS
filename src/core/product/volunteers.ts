import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {activeSeason} from '../season/active.ts';
import {permits} from '../access/policy.ts';
import {keyedDigest,type ImportKeys} from '../registration/crypto.ts';
import {localToUtc} from '../operations/deadlines.ts';
import {stageVolunteer,reviewVolunteer,createShift,assignVolunteer,listVolunteerAdmin,readVolunteerTask,volunteerEvent} from '../volunteer/service.ts';
type Authority='LOCAL'|'CLOUD';
async function scope(db:Database,p:Principal,authority:Authority){const s=await activeSeason(db);if(!s.epoch_id||s.authority!==authority||!await permits(db,p,'volunteer.manage',{seasonId:s.id}))throw Error('NOT_FOUND');return {seasonId:s.id,epochId:s.epoch_id,timezone:s.timezone};}
export async function volunteerDesk(db:Database,keys:ImportKeys,p:Principal,authority:Authority){
 const s=await scope(db,p,authority),v=await listVolunteerAdmin(db,p,s,keys,authority);
 const accounts=await db.query<{id:string;name:string}>(stmt("SELECT u.id,sp.display_name name FROM staff_profile sp JOIN user_account u ON u.id=sp.user_id AND u.state='ACTIVE' WHERE sp.season_id=? AND sp.kind='VOLUNTEER' ORDER BY sp.display_name",s.seasonId));
 const categories=await db.query(stmt('SELECT id,label FROM category WHERE season_id=? ORDER BY code',s.seasonId));
 const assignments=await db.query(stmt(`SELECT a.id,a.application_id,a.shift_id,a.task_label,sp.display_name name,t.state,coalesce((SELECT kind FROM volunteer_event e WHERE e.assignment_id=a.id ORDER BY revision DESC LIMIT 1),'ASSIGNED') progress FROM volunteer_assignment a JOIN volunteer_application va ON va.id=a.application_id JOIN scoped_task t ON t.id=a.task_id LEFT JOIN staff_profile sp ON sp.user_id=a.user_id AND sp.season_id=va.season_id WHERE va.season_id=? ORDER BY a.created_at`,s.seasonId));
 return {...v,accounts,categories,assignments,timezone:s.timezone};
}
const str=(v:unknown,max=160):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
export async function volunteerAction(db:Database,keys:ImportKeys,p:Principal,authority:Authority,action:string,b:Record<string,unknown>){
 const s=await scope(db,p,authority);
 if(action==='stage'&&str(b.name)&&str(b.phone,10)&&str(b.availability,300)&&Array.isArray(b.skills)&&b.skills.every(x=>str(x,60)))return stageVolunteer(db,p,s,{sourceRef:'product-'+await keyedDigest(keys,'volunteer-source',[s.seasonId,b.name.trim(),b.phone]),name:b.name,phone:b.phone,skills:b.skills,availability:b.availability},keys,authority);
 if(action==='review'&&str(b.applicationId)&&Number.isSafeInteger(b.expectedRevision)&&['ACCEPTED','REJECTED','REVIEW_REQUIRED'].includes(String(b.decision))&&['COMMITTEE_REVIEW','NOT_AVAILABLE','SKILLS_NOT_MATCHED','FOLLOW_UP_REQUIRED'].includes(String(b.reasonCode))){
  const userId=b.decision==='ACCEPTED'&&str(b.userId)?b.userId:undefined;if(b.decision==='ACCEPTED'&&!userId)throw Error('VOLUNTEER_ACCOUNT_REQUIRED');
  if(userId&&!(await db.query(stmt("SELECT 1 FROM staff_profile WHERE season_id=? AND user_id=? AND kind='VOLUNTEER'",s.seasonId,userId))).length)throw Error('VOLUNTEER_ACCOUNT_REQUIRED');
  return reviewVolunteer(db,p,s,b.applicationId,{expectedRevision:Number(b.expectedRevision),decision:b.decision as 'ACCEPTED'|'REJECTED'|'REVIEW_REQUIRED',reasonCode:String(b.reasonCode),...(userId?{userId}:{})},authority,new Date(),true);
 }
 if(action==='shift'&&str(b.categoryId)&&str(b.label,100)&&str(b.startsAt,19)&&str(b.endsAt,19)){
  const at=(v:string)=>localToUtc(v.length===16?v+':00':v,s.timezone);
  return createShift(db,p,s,{categoryId:b.categoryId,label:b.label,startsAt:at(b.startsAt),endsAt:at(b.endsAt)},authority);
 }
 if(action==='assign'&&str(b.applicationId)&&str(b.shiftId)&&str(b.label,120))return assignVolunteer(db,p,s,b.applicationId,b.shiftId,b.label,authority);
 throw Error('INVALID_REQUEST');
}
export async function productVolunteerTask(db:Database,p:Principal,authority:Authority,id:string){const s=await activeSeason(db);if(s.authority!==authority||!(await db.query(stmt('SELECT 1 FROM scoped_task WHERE id=? AND season_id=?',id,s.id))).length)throw Error('NOT_FOUND');try{return await readVolunteerTask(db,p,id,authority)}catch{
 const c=(await db.query<{category_id:string;label:string;starts_at:string;ends_at:string;state:string;teams:string}>(stmt(`SELECT a.category_id,v.label,s.starts_at,s.ends_at,r.state,(SELECT group_concat(coalesce(t.final_name,t.initial_name),' / ') FROM round_slot rs JOIN team t ON t.id=rs.team_id WHERE rs.round_id=r.id) teams FROM round_camera_assignment a JOIN round_attempt b ON b.id=a.attempt_id AND b.state<>'VOID' JOIN round r ON r.id=b.round_id JOIN schedule_slot s ON s.id=r.schedule_slot_id JOIN venue_resource v ON v.id=s.resource_id WHERE a.task_id=? AND a.season_id=? AND a.user_id=? AND a.state='ACTIVE'`,id,s.id,p.userId)))[0];
 if(!c||!await permits(db,p,'volunteer.task',{seasonId:s.id,categoryId:c.category_id,taskId:id}))throw Error('NOT_FOUND');
 return {taskId:id,label:c.label,taskLabel:'تصوير الجولة · '+c.teams,startsAt:c.starts_at,endsAt:c.ends_at,revision:0,events:[],camera:true,state:c.state};}}

export async function productVolunteerEvent(db:Database,p:Principal,authority:Authority,id:string,b:Record<string,unknown>){const task=await productVolunteerTask(db,p,authority,id);if('camera' in task)throw Error('CAMERA_TASK_READ_ONLY');if(!['CHECKED_IN','COMPLETED'].includes(String(b.kind))||!Number.isSafeInteger(b.expectedRevision))throw Error('INVALID_REQUEST');return volunteerEvent(db,p,id,{kind:b.kind as 'CHECKED_IN'|'COMPLETED',expectedRevision:Number(b.expectedRevision)},authority);}
