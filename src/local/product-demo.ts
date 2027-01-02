import {encryptPayload,type ImportKeys} from '../core/registration/crypto.ts';
import {stmt,type Database,type Statement} from '../core/db/port.ts';
import {provisionUser,AuthService} from '../core/auth/service.ts';
import {registerField2027,persistDraw} from '../core/robotics/draw.ts';
import {assignRoundStaff} from '../core/robotics/staff.ts';
const season='demo-season',rule='product-demo-rule',epoch='demo-epoch';
const names=['أفق','نواة','نبض','مدار','إبداع','روّاد','شعاع','أطلس','قمة','برق','غد','نجوم','مبتكرون','أجيال','وصلة','مجرة','استكشاف','ريادة','توازن','طاقة','تحدي','أثر','تكوين','انطلاق'];
/** 24 wholly fictional teams; approved synthetic schedule only. Never import actual people here. */
export async function seedProductDemo(db:Database,password:string,now=new Date(),keys?:ImportKeys){
 const at=now.toISOString(),day1=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Damascus'}).format(now),day2=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Damascus'}).format(new Date(now.getTime()+86400000)),layout=await registerField2027(db,at),service=new AuthService(db);
 const logins=['manager','judge','judgeb','chief','reception','inspector','research','social','camera','camerab'];
 const people:Record<string,string>={};
 for(const login of logins)people[login]=await provisionUser(db,'demo.'+login,password);
 const manager=people.manager!,chief=people.chief!;
 const commands:Statement[]=[
  stmt("UPDATE season SET status='ACTIVE',title='تحدي سايبوتس الوطني 2027 · تجريبي',event_day1=?,event_day2=? WHERE id=?",day1,day2,season),
  stmt("UPDATE category SET max_roster=5,label=CASE code WHEN 'SCHOOL' THEN 'المدارس' ELSE 'الجامعات' END WHERE season_id=?",season),
  stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)',rule,season,'synthetic','synthetic',JSON.stringify({fieldLayoutId:layout.id,robotMaxDimensionMm:300}),'APPROVED',chief,at,at),
  stmt('INSERT INTO season_current_rule VALUES(?,?)',season,rule),
  ...Object.entries(people).map(([who,id])=>stmt('INSERT INTO staff_profile VALUES(?,?,?,?,?)',season,id,({manager:'مدير تجريبي',judge:'حكم الحلبة الأولى',judgeb:'حكم الحلبة الثانية',chief:'رئيس الحكام',reception:'موظف الاستقبال',inspector:'مسؤول الفحص التقني',research:'حكم البحث',social:'حكم التواصل',camera:'متطوع الحلبة الأولى',camerab:'متطوع الحلبة الثانية'} as Record<string,string>)[who]!,['judge','judgeb','chief','research','social','inspector'].includes(who)?'JUDGE':['camera','camerab'].includes(who)?'VOLUNTEER':'STAFF',at)),
  ...[['manager','SEASON_ADMIN'],['manager','REGISTRATION'],['reception','RECEPTION']].map(([who,role])=>stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)',crypto.randomUUID(),people[who!]!,role!,season,'ACTIVE',at,manager)),
  ...[1,2].map(i=>stmt('INSERT INTO venue_resource VALUES(?,?,?,?,?,?)','product-hall-'+i,season,'FIELD','الحلبة '+i,1,1)),
  stmt('INSERT INTO schedule_proposal VALUES(?,?,?,?,?,?,?)','product-plan',season,rule,'synthetic','synthetic','APPROVED',at)
 ];
 for(const [i,name] of names.entries()){
  const category=i<12?'demo-SCHOOL':'demo-UNI',code=(i<12?'S':'U')+String(i%12+1).padStart(2,'0');
  commands.push(stmt('INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)','fiction-team-'+i,season,category,code,name,'fiction-'+i,3+i%3,'ACCEPTED',at));
 }
 // Synthetic locked roster snapshots for reception practice; ciphertext is never displayed directly.
 if(keys){
  commands.push(stmt('INSERT INTO import_run VALUES(?,?,?,?,?,?,?,?)','product-form2-run',season,'fixture-form2','FORM2','synthetic','COMMITTED',12,at));
  for(let i=0;i<12;i++){
   const id='fiction-team-'+i,review='fixture-review-'+i,submission='fixture-roster-'+i,response='fixture-response-'+i,memberCount=3+i%3,source='fixture-form2',identity='fixture-identity-'+i,fingerprint='fixture-fingerprint-'+i;
   const members=Array.from({length:memberCount},(_,m)=>({name:'عضو تجريبي '+(i+1)+'-'+(m+1),birthDateRaw:'2010-01-01',institution:'مدرسة تجريبية',gradeRaw:'10'})),supervisor={name:'مشرف تجريبي '+(i+1),phone:'',role:'مشرف',ageConfirmation:'Yes'};
   const payload={submitted:at,initialName:names[i],finalName:null,categoryLabel:'Schools',contactPhone:'',declaredCount:memberCount,members,supervisor,email:'',consentRef:'synthetic'};
   commands.push(stmt('INSERT INTO registration_response VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',response,season,'product-form2-run',source,'FORM2',identity,fingerprint,'SCHOOL',id,await encryptPayload(keys,[season,source,identity,fingerprint].join(':'),payload),'CANDIDATE',at),
     stmt('INSERT INTO roster_submission(id,season_id,team_id,response_id,declared_count,state,created_at) VALUES(?,?,?,?,?,?,?)',submission,season,id,response,memberCount,'ACCEPTED',at),
     stmt('INSERT INTO roster_review VALUES(?,?,?,?,?,?,?,?,?,?)',review,season,id,submission,2,'LOCKED','[]',manager,rule,at),
     stmt("UPDATE team SET roster_status='LOCKED',revision=2 WHERE id=?",id),
     stmt('INSERT INTO payment VALUES(?,?,?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),season,id,1,'CONFIRMED',1000,'SYP','FIXTURE_ONLY','SYNTHETIC_FIXTURE',manager,at));
   for(const [m,member] of members.entries()){const mid='fixture-member-'+i+'-'+m,file='fixture-file-'+i+'-'+m;
    commands.push(stmt('INSERT INTO roster_member VALUES(?,?,?,?,?,?,?)',mid,season,id,review,m+1,await encryptPayload(keys,[season,id,review,mid].join(':'),member),at),
     stmt('INSERT INTO file_ref VALUES(?,?,?,?,?,?,?,?)',file,season,'not-a-real-pdf','synthetic','application/pdf',1,'PRIVATE',at),
     stmt('INSERT INTO consent_record VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),season,id,submission,m+1,1,'fixture',file,'GUARDIAN',1,1,1,0,0,manager,at));}
   const sup='fixture-supervisor-'+i;commands.push(stmt('INSERT INTO supervisor_assignment VALUES(?,?,?,?,?,?)',sup,season,id,review,await encryptPayload(keys,[season,id,review,sup].join(':'),supervisor),at));
  }
 }
 for(let i=0;i<24;i++){const cat=i<12?'demo-SCHOOL':'demo-UNI',task='inspection-task-'+i,inspector=people.inspector!;
  commands.push(stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',task,season,cat,'INSPECTION','ACTIVE',inspector,at),
    stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),inspector,'INSPECTOR',season,cat,task,'ACTIVE',at,manager),
    stmt('INSERT INTO inspection_assignment VALUES(?,?,?,?)',task,season,cat,'fiction-team-'+i));}
 const start=Math.floor(now.getTime()/60000)*60000+60000;
 const rounds:{id:string;drawTask:string;chiefTask:string;hall:number}[]=[];
 for(const [c,category] of ['demo-SCHOOL','demo-UNI'].entries()){
  for(let wave=0;wave<4;wave++)for(let match=0;match<6;match++){
   const i=c*24+wave*6+match,hall=match%2+1,slot='product-slot-'+i,id='product-round-'+i,jud=people[hall===1?'judge':'judgeb']!,drawTask='draw-task-'+i,chiefTask='chief-task-'+i;
   // Round-robin rotating opponents: each team plays once per wave, no repeat partner.
   const a=c*12+match,b=c*12+6+(match+wave)%6,when=new Date(start+(c*12+wave*3+Math.floor(match/2))*360000).toISOString(),end=new Date(Date.parse(when)+180000).toISOString();
   commands.push(stmt('INSERT INTO schedule_slot VALUES(?,?,?,?,?,?,?)',slot,season,'product-hall-'+hall,'product-plan',when,end,'ACTIVE'),
    stmt('INSERT INTO round VALUES(?,?,?,?,?,?,?)',id,season,category,slot,'NORMAL',wave*6+match+1,'PLANNED'),stmt('INSERT INTO competition_round_group VALUES(?,?)',id,wave+1),
    ...[[a,'A'],[b,'B']].map(([team,side])=>stmt('INSERT INTO round_slot VALUES(?,?,?,?,?,?,?)',crypto.randomUUID(),season,category,id,String(side),'fiction-team-'+team,1)),
    ...[[jud,'ROBOTICS_JUDGE',drawTask],[chief,'COMPETITION_CHIEF',chiefTask]].flatMap(([u,role,t])=>[
      stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',t!,season,category,'ROBOTICS','ACTIVE',u!,at),
      stmt('INSERT INTO round_task_link VALUES(?,?,?,?)',t!,season,category,id),
      stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),u!,role!,season,category,t!,'ACTIVE',at,manager)
    ]));
   rounds.push({id,drawTask,chiefTask,hall});
  }
 }
 for(const [i] of names.entries()){
  const cat=i<12?'demo-SCHOOL':'demo-UNI';
  for(const [department,components] of [['RESEARCH',['REPORT','PRESENTATION','DISCUSSION']],['SOCIAL',['C1','C2','C3','C4']]] as const)for(const component of components){
   const u=people[department==='RESEARCH'?'research':'social']!,id='eval-'+i+'-'+component,ct='review-'+i+'-'+component;
   for(const [task,user,role,table] of [[id,u,department+'_JUDGE','evaluation_assignment'],[ct,chief,'COMPETITION_CHIEF','evaluation_chief_scope']]){
    commands.push(stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',task!,season,cat,department,'ACTIVE',user!,at),
     stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),user!,role!,season,cat,task!,'ACTIVE',at,manager),
     stmt('INSERT INTO '+table+'(task_id,season_id,category_id,team_id,department,component,rule_version_id) VALUES(?,?,?,?,?,?,?)',task!,season,cat,'fiction-team-'+i,department,component,rule));
   }
  }
 }
 await db.batch(commands);
 // Prepared attempt+assigned judge for each fixture round; no timing events are ever seeded.
 const auth=await Promise.all(['judge','judgeb','chief'].map(login=>service.login('demo.'+login,password)));
 if(auth.some(a=>a.kind!=='ok'))throw Error('PRODUCT_DEMO_AUTH');
 const principals=auth.map(a=>a.kind==='ok'?a.principal:null!);
 for(const round of rounds){
  const p=principals[round.hall-1]!,draw=await persistDraw(db,p,{roundId:round.id,taskId:round.drawTask,epochId:epoch,layoutId:layout.id},'LOCAL',now);
  await assignRoundStaff(db,principals[2]!,{attemptId:draw.attemptId,chiefTaskId:round.chiefTask,epochId:epoch,expectedRevision:1,cameraUserId:people[round.hall===1?'camera':'camerab']!,judges:[{userId:p.userId,role:'SINGLE'}]},'LOCAL',now);
  // Drawing-only fixture task is no longer actionable after assignment.
  await db.batch([stmt("UPDATE scoped_task SET state='CLOSED' WHERE id=?",round.drawTask),stmt("UPDATE role_assignment SET state='REVOKED' WHERE task_id=?",round.drawTask)]);
 }
}
