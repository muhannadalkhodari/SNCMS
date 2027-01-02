import {stmt,type Database} from '../core/db/port.ts';
import {AuthService,provisionUser} from '../core/auth/service.ts';
import {registerField2027,persistDraw} from '../core/robotics/draw.ts';
import {assignRoundStaff} from '../core/robotics/staff.ts';
/** Disposable development fixture only. Do not use to initialize a real competition. */
export async function seedSyntheticRound(db:Database,password:string,mode:'SINGLE'|'DUAL'='SINGLE',state:'PLANNED'|'RUNNING'|'ENDED'='ENDED'){
 const at=new Date().toISOString(),service=new AuthService(db);
 const judge=await provisionUser(db,'demo.judge',password),judgeB=await provisionUser(db,'demo.judgeb',password),chief=await provisionUser(db,'demo.chief',password),camera=await provisionUser(db,'demo.camera',password);
 const layout=await registerField2027(db,at),season='demo-robotics',category='demo-school';
 await db.batch([
  stmt('INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES(?,?,?,?,?,?)',season,'robotics-fixture','Synthetic Robotics','DRAFT','Asia/Damascus',at),
  stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',category,season,'SCHOOL','Synthetic',3,6,200,'test','test',at),
  stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','demo-robot-rule',season,'fixture','synthetic',JSON.stringify({fieldLayoutId:layout.id,robotMaxDimensionMm:300}),'APPROVED',chief,at,at),
  stmt('INSERT INTO season_current_rule(season_id,rule_version_id) VALUES(?,?)',season,'demo-robot-rule'),
  stmt('INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES(?,?,?,?,?,?)','demo-robot-epoch',season,1,'LOCAL','ACTIVE',at),
  stmt('INSERT INTO venue_resource(id,season_id,type,label,capacity,active) VALUES(?,?,?,?,?,?)','demo-field',season,'FIELD','Synthetic',1,1),
  stmt('INSERT INTO schedule_proposal(id,season_id,rule_version_id,seed,input_digest,status,created_at) VALUES(?,?,?,?,?,?,?)','demo-sp',season,'demo-robot-rule','fixture','fixture','APPROVED',at),
  stmt('INSERT INTO schedule_slot(id,season_id,resource_id,proposal_id,starts_at,ends_at,state) VALUES(?,?,?,?,?,?,?)','demo-slot',season,'demo-field','demo-sp','2027-03-28T08:00:00.000Z','2027-03-28T08:03:00.000Z','ACTIVE'),
  stmt('INSERT INTO round(id,season_id,category_id,schedule_slot_id,kind,ordinal,state) VALUES(?,?,?,?,?,?,?)','demo-round',season,category,'demo-slot','NORMAL',1,'PLANNED'),
  ...[['demo-robo-a','A'],['demo-robo-b','B']].flatMap(([id,side])=>[stmt('INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)',id!,season,category,id!,'Synthetic '+side,id!,3,'ACCEPTED',at),stmt('INSERT INTO round_slot(id,season_id,category_id,round_id,slot,team_id,count_in_ranking) VALUES(?,?,?,?,?,?,?)','demo-slot-'+side,season,category,'demo-round',side!,id!,1)]),
  ...[[judge,'ROBOTICS_JUDGE','demo-draw-task'],[chief,'COMPETITION_CHIEF','demo-chief-task']].flatMap(([u,role,t],i)=>[stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',t!,season,category,'ROBOTICS','ACTIVE',u!,at),stmt('INSERT INTO round_task_link(task_id,season_id,category_id,round_id) VALUES(?,?,?,?)',t!,season,category,'demo-round'),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)','demo-robo-grant'+i,u!,role!,season,category,t!,'ACTIVE',at,chief)])
 ]);
 const j=await service.login('demo.judge',password),c=await service.login('demo.chief',password);if(j.kind!=='ok'||c.kind!=='ok')throw Error('SYNTHETIC_LOGIN');
 const draw=await persistDraw(db,j.principal,{roundId:'demo-round',taskId:'demo-draw-task',epochId:'demo-robot-epoch',layoutId:layout.id},'LOCAL');
 const staff=await assignRoundStaff(db,c.principal,{attemptId:draw.attemptId,chiefTaskId:'demo-chief-task',epochId:'demo-robot-epoch',expectedRevision:1,cameraUserId:camera,judges:mode==='SINGLE'?[{userId:judge,role:'SINGLE'}]:[{userId:judge,role:'A'},{userId:judgeB,role:'B'}]},'LOCAL');
 // No actual field or attendance facts: this explicitly transitions only the disposable fixture.
 await db.batch([stmt('UPDATE round_attempt SET state=? WHERE id=?',state,draw.attemptId),stmt('UPDATE round SET state=? WHERE id=?',state,'demo-round')]);
 return {service,j,c,draw,staff,season,category,judgeB,camera};
}
