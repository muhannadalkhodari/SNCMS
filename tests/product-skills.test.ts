import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime} from '../src/local/demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {provisionUser} from '../src/core/auth/service.ts';import {stmt} from '../src/core/db/port.ts';import {skillsAction,skillsDesk} from '../src/core/product/skills.ts';import {registerSkillsAttempt} from '../src/core/robotics/skills.ts';
test('skills reservations use named teams, event windows, independent approval, no field/team conflicts and two honorary attempts only',async()=>{
 const pw=randomHex(16),d=await createDemoRuntime(pw),at=new Date().toISOString();try{
 const admin=await provisionUser(d.db,'skills.admin',pw),scheduler=await provisionUser(d.db,'skills.scheduler',pw),other=await provisionUser(d.db,'skills.other',pw);
 await d.db.batch([stmt("UPDATE season SET status='ACTIVE',event_day1='2027-03-25',event_day2='2027-03-26' WHERE id='demo-season'"),...[[admin,'SEASON_ADMIN'],[scheduler,'SCHEDULER']].map(([id,role],i)=>stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)','skill-role-'+i,id!,role!,'demo-season','ACTIVE',at,admin)),stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','test-rule','demo-season','fixture','synthetic','{}','APPROVED',admin,at,at),stmt('INSERT INTO season_current_rule VALUES(?,?)','demo-season','test-rule'),...[0,1].map(i=>stmt('INSERT INTO venue_resource VALUES(?,?,?,?,?,?)','skill-field-'+i,'demo-season','FIELD','حلبة '+i,1,1)),...[0,1].map(i=>stmt("INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,roster_status,created_at) VALUES(?,?,?,?,?,?,?,'ACCEPTED','LOCKED',?)",'skill-team-'+i,'demo-season','demo-SCHOOL','T'+i,'Synthetic '+i,'key-'+i,3,at))]);
 const a=await d.authService.login('skills.admin',pw),s=await d.authService.login('skills.scheduler',pw),o=await d.authService.login('skills.other',pw);if(a.kind!=='ok'||s.kind!=='ok'||o.kind!=='ok')throw Error();
 const stage=(teamId='skill-team-0',field='skill-field-0',start='2027-03-25T09:00',end='2027-03-25T09:05')=>skillsAction(d.db,s.principal,'SCHOOL','stage',{teamId,field,start,end},'LOCAL');
 const action=(p:typeof a.principal,act:string,id:string)=>skillsAction(d.db,p,'SCHOOL',act,{id},'LOCAL');
 const first=await stage();assert.ok('state' in first);assert.equal(first.state,'DRAFT');
 await assert.rejects(stage('skill-team-1','skill-field-0'));await assert.rejects(stage('skill-team-0','skill-field-1'));
 await assert.rejects(action(s.principal,'approve',first.id));await assert.rejects(action(s.principal,'register',first.id));await assert.rejects(action(o.principal,'approve',first.id));
 await action(a.principal,'approve',first.id);
 await assert.rejects(registerSkillsAttempt(d.db,s.principal,{seasonId:'demo-season',categoryId:'demo-SCHOOL',epochId:'demo-epoch',ruleVersionId:'test-rule'},'skill-team-1',first.id,'LOCAL'));
 const r=await action(s.principal,'register',first.id);assert.ok('attemptNo' in r);assert.equal(r.attemptNo,1);
 await assert.rejects(action(a.principal,'cancel',first.id));
 await assert.rejects(stage('skill-team-1','skill-field-0'));await assert.rejects(stage('skill-team-0','skill-field-1'));
 const second=await stage('skill-team-0','skill-field-0','2027-03-25T09:10','2027-03-25T09:15');await assert.rejects(stage('skill-team-0','skill-field-0','2027-03-25T09:20','2027-03-25T09:25'));
 await action(a.principal,'approve',second.id);const r2=await action(s.principal,'register',second.id);assert.ok('attemptNo' in r2);assert.equal(r2.attemptNo,2);
 assert.deepEqual((await d.db.query<{slot:string;count_in_ranking:number}>(stmt("SELECT slot,count_in_ranking FROM round_slot"))).map(x=>[x.slot,x.count_in_ranking]),[['SOLO',0],['SOLO',0]]);
 assert.equal((await d.db.query(stmt('SELECT * FROM round_timing_event'))).length,0);
 const view=await skillsDesk(d.db,a.principal,'SCHOOL','LOCAL');assert.equal(view.reservations.length,2);assert.equal(view.honoraryOnly,true);
 }finally{d.db.close()}
});
