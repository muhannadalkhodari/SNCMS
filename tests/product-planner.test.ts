import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime} from '../src/local/demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {provisionUser} from '../src/core/auth/service.ts';import {stmt} from '../src/core/db/port.ts';
import {createScheduleDraft,editScheduleDraft,approveScheduleDraft,scheduleDetail} from '../src/core/product/schedule.ts';
test('schedule draft generation for odd categories, conflict-safe edit, independent approval, no automatic start and no replacement after preparation',async()=>{
 const pw=randomHex(16),d=await createDemoRuntime(pw),at=new Date().toISOString();
 try{
 const admin=await provisionUser(d.db,'plan.admin',pw),scheduler=await provisionUser(d.db,'plan.scheduler',pw);
 await d.db.batch([stmt("UPDATE season SET status='ACTIVE',event_day1='2027-03-25',event_day2='2027-03-26' WHERE id='demo-season'"),
 ...[[admin,'SEASON_ADMIN'],[scheduler,'SCHEDULER']].map(([id,role],i)=>stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)','plan-role-'+i,id!,role!,'demo-season','ACTIVE',at,admin)),
 stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','test-rule','demo-season','fixture','synthetic','{}','APPROVED',admin,at,at),stmt('INSERT INTO season_current_rule VALUES(?,?)','demo-season','test-rule'),
 ...[0,1].map(i=>stmt('INSERT INTO venue_resource VALUES(?,?,?,?,?,?)','plan-field-'+i,'demo-season','FIELD','حلبة '+i,1,1)),
 ...Array.from({length:8},(_,i)=>stmt("INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,roster_status,created_at) VALUES(?,?,?,?,?,?,?,'ACCEPTED','LOCKED',?)",'plan-team-'+i,'demo-season',i<3?'demo-SCHOOL':'demo-UNI','T'+i,'Synthetic '+i,'key-'+i,3,at))]);
 const a=await d.authService.login('plan.admin',pw),s=await d.authService.login('plan.scheduler',pw);if(a.kind!=='ok'||s.kind!=='ok')throw Error();
 const input={windows:[0,1].map(i=>({field:'plan-field-'+i,start:'2027-03-25T09:00',end:'2027-03-25T13:00'})),slotMinutes:6,restMinutes:5};
 await assert.rejects(createScheduleDraft(d.db,a.principal,input,'LOCAL'),/NOT_FOUND/);
 const draft=await createScheduleDraft(d.db,s.principal,input,'LOCAL');assert.equal(draft.matches,16);assert.equal(draft.state,'DRAFT');assert.equal(draft.unresolved,0);
 const detail=await scheduleDetail(d.db,s.principal,draft.id);assert.equal(detail.rows.length,16);assert.equal((await d.db.query(stmt("SELECT id FROM round WHERE state='PLANNED'"))).length,0);
 const [one,two]=detail.rows;
 const local=(v:string)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Damascus',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(v)).replace(' ','T');
 await assert.rejects(editScheduleDraft(d.db,s.principal,draft.id,{revision:1,roundId:one!.id,field:two!.field,start:local(two!.start)},'LOCAL'));
 const moved=await editScheduleDraft(d.db,s.principal,draft.id,{revision:1,roundId:one!.id,field:one!.field,start:'2027-03-25T12:48'},'LOCAL');assert.equal(moved.revision,2);
 await assert.rejects(approveScheduleDraft(d.db,s.principal,draft.id,2,'LOCAL'),/NOT_FOUND/);await assert.rejects(approveScheduleDraft(d.db,a.principal,draft.id,1,'LOCAL'),/REVIEW_REQUIRED/);
 await approveScheduleDraft(d.db,a.principal,draft.id,2,'LOCAL');
 assert.equal((await d.db.query(stmt("SELECT id FROM round WHERE state='PLANNED'"))).length,16);
 assert.equal((await d.db.query(stmt("SELECT id FROM round_timing_event"))).length,0);
 const draft2=await createScheduleDraft(d.db,s.principal,input,'LOCAL');await approveScheduleDraft(d.db,a.principal,draft2.id,1,'LOCAL');
 assert.equal((await d.db.query(stmt("SELECT id FROM round WHERE state='PLANNED'"))).length,16);assert.equal((await d.db.query(stmt("SELECT id FROM round WHERE state='VOID'"))).length,16);
 const draft3=await createScheduleDraft(d.db,s.principal,input,'LOCAL');await d.db.batch([stmt("UPDATE round SET state='READY' WHERE id=(SELECT id FROM round WHERE state='PLANNED' LIMIT 1)")]);
 await assert.rejects(approveScheduleDraft(d.db,a.principal,draft3.id,1,'LOCAL'),/ACTIVE_OPERATIONS/);
 }finally{d.db.close()}
});
