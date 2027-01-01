import {test} from 'node:test';
import assert from 'node:assert/strict';
import {field2027,generateDraw,registerField2027,persistDraw,retryRound} from '../src/core/robotics/draw.ts';
import {SqliteDatabase} from '../src/local/db/sqlite.ts';
import {migrate} from '../src/core/db/migrations.ts';
import {stmt,type Database} from '../src/core/db/port.ts';
import {AuthService,provisionUser} from '../src/core/auth/service.ts';
import {assignRoundStaff} from '../src/core/robotics/staff.ts';
import {permits} from '../src/core/access/policy.ts';
import {randomHex} from '../src/core/auth/crypto.ts';
import {Miniflare} from 'miniflare';
import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
test('digitally verified 2027 positions and independent uniform candidate sets',()=>{
 assert.equal(field2027.length,23);assert.equal(field2027.find(x=>x.code==='F2')?.xMm,875);assert.equal(field2027.find(x=>x.code==='R7')?.xMm,2075);assert.equal(field2027.find(x=>x.code==='M1')?.yMm,75);
 const a=generateDraw(field2027,'SCHOOL',()=>0),b=generateDraw(field2027,'UNI',()=>0);assert.equal(a.length,6);assert.equal(b.length,7);assert.equal(b.at(-1)?.positionCode,'M1');
 const counts=new Map<string,number>();for(const p of a){const group=field2027.find(x=>x.code===p.positionCode)!.group;counts.set(group,(counts.get(group)??0)+1);}
 assert.deepEqual([...counts.entries()],[['FOREST',3],['SEA',1],['RIVER',2]]);
 for(let i=0;i<100;i++){const p=generateDraw(field2027,'UNI');assert.equal(new Set(p.map(x=>x.positionCode)).size,7);}
});
async function scenario(db:Database){
 const now=new Date(),at=now.toISOString(),pw=randomHex(16);await migrate(db,at);
 const judge=await provisionUser(db,'judge.test',pw),chief=await provisionUser(db,'chief.test',pw),service=new AuthService(db),layout=await registerField2027(db,at);
 await db.batch([stmt('INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES(?,?,?,?,?,?)','s','synthetic','Test','DRAFT','UTC',at),stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','c','s','SCHOOL','Test',3,6,200,'t','t',at),stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','r','s','fixture','synthetic',JSON.stringify({fieldLayoutId:layout.id}),'APPROVED',chief,at,at),stmt('INSERT INTO season_current_rule(season_id,rule_version_id) VALUES(?,?)','s','r'),stmt('INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES(?,?,?,?,?,?)','e','s',1,'LOCAL','ACTIVE',at),stmt('INSERT INTO venue_resource(id,season_id,type,label,capacity,active) VALUES(?,?,?,?,?,?)','f','s','FIELD','Synthetic',1,1),stmt('INSERT INTO schedule_proposal(id,season_id,rule_version_id,seed,input_digest,status,created_at) VALUES(?,?,?,?,?,?,?)','sp','s','r','test','digest','APPROVED',at),stmt('INSERT INTO schedule_slot(id,season_id,resource_id,proposal_id,starts_at,ends_at,state) VALUES(?,?,?,?,?,?,?)','sl','s','f','sp','2027-03-28T08:00:00.000Z','2027-03-28T08:03:00.000Z','ACTIVE'),stmt('INSERT INTO round(id,season_id,category_id,schedule_slot_id,kind,ordinal,state) VALUES(?,?,?,?,?,?,?)','round','s','c','sl','NORMAL',1,'PLANNED'),
 ...[[judge,'ROBOTICS_JUDGE','judge-task'],[chief,'COMPETITION_CHIEF','chief-task']].flatMap(([u,role,t],i)=>[stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',t!,'s','c','ROBOTICS','ACTIVE',u!,at),stmt('INSERT INTO round_task_link(task_id,season_id,category_id,round_id) VALUES(?,?,?,?)',t!,'s','c','round'),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)','grant'+i,u!,role!,'s','c',t!,'ACTIVE',at,chief)])]);
 const j=await service.login('judge.test',pw),c=await service.login('chief.test',pw);if(j.kind!=='ok'||c.kind!=='ok')throw Error();
 const input={roundId:'round',taskId:'judge-task',epochId:'e',layoutId:layout.id};
 await assert.rejects(persistDraw(db,c.principal,input,'LOCAL'),/NOT_FOUND/);
 const draw=await persistDraw(db,j.principal,input,'LOCAL');assert.equal(draw.pieces.length,6);
 await assert.rejects(persistDraw(db,j.principal,input,'LOCAL'));
 const judgeB=await provisionUser(db,'judgeb.test',pw),camera=await provisionUser(db,'camera.test',pw);
 await db.batch([...['ta','tb'].map(id=>stmt('INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)',id,'s','c',id,'Synthetic team',id,3,'ACCEPTED',at)),stmt('INSERT INTO round_slot(id,season_id,category_id,round_id,slot,team_id,count_in_ranking) VALUES(?,?,?,?,?,?,?)','slot-a','s','c','round','A','ta',1),stmt('INSERT INTO round_slot(id,season_id,category_id,round_id,slot,team_id,count_in_ranking) VALUES(?,?,?,?,?,?,?)','slot-b','s','c','round','B','tb',1)]);
 const staffBase={attemptId:draw.attemptId,chiefTaskId:'chief-task',epochId:'e',expectedRevision:1,cameraUserId:camera};
 await assert.rejects(assignRoundStaff(db,c.principal,{...staffBase,judges:[{userId:judge,role:'SINGLE'}],cameraUserId:judge},'LOCAL'),/STAFF_ROLE_CONFLICT/);
 const single=await assignRoundStaff(db,c.principal,{...staffBase,judges:[{userId:judge,role:'SINGLE'}]},'LOCAL');assert.equal(single.mode,'SINGLE');
 const dual=await assignRoundStaff(db,c.principal,{...staffBase,expectedRevision:2,judges:[{userId:judge,role:'A'},{userId:judgeB,role:'B'}]},'LOCAL');assert.equal(dual.mode,'DUAL');
 const assignments=await db.query(stmt("SELECT role,allowed_round_slot_id FROM round_judge_assignment WHERE attempt_id=? AND state='ACTIVE' ORDER BY role",draw.attemptId));
 assert.deepEqual(assignments,[{role:'A',allowed_round_slot_id:'slot-a'},{role:'B',allowed_round_slot_id:'slot-b'}]);
 const cam=await service.login('camera.test',pw);if(cam.kind!=='ok')throw Error();
 assert.equal(await permits(db,cam.principal,'robotics.submit',{seasonId:'s',categoryId:'c',taskId:dual.cameraTaskId}),false);
 assert.equal(await permits(db,cam.principal,'volunteer.task',{seasonId:'s',categoryId:'c',taskId:dual.cameraTaskId}),true);
 const retry=await retryRound(db,c.principal,{roundId:'round',taskId:'chief-task',epochId:'e',expectedAttemptId:draw.attemptId,reasonCode:'TEST_RETRY'},'LOCAL');
 assert.equal(retry.drawId,draw.drawId);assert.equal(retry.attemptNo,2);
 const rows=await db.query(stmt('SELECT state,draw_id FROM round_attempt ORDER BY attempt_no'));
 assert.deepEqual(rows,[{state:'VOID',draw_id:draw.drawId},{state:'PLANNED',draw_id:draw.drawId}]);
 await assert.rejects(retryRound(db,c.principal,{roundId:'round',taskId:'chief-task',epochId:'e',expectedAttemptId:draw.attemptId,reasonCode:'TEST_RETRY'},'LOCAL'),/STALE_ATTEMPT/);
 await assert.rejects(db.batch([stmt('DELETE FROM draw_piece')]),/IMMUTABLE/);
 assert.equal((await db.query(stmt('SELECT id FROM audit_event'))).length,4);
 assert.equal((await db.query(stmt("SELECT id FROM round_judge_assignment WHERE state='ACTIVE'"))).length,0);
 assert.equal(await permits(db,cam.principal,'volunteer.task',{seasonId:'s',categoryId:'c',taskId:dual.cameraTaskId}),false);
}
test('SQLite one draw, immutable attempt retries same distribution',async()=>{const db=new SqliteDatabase(':memory:');try{await scenario(db)}finally{db.close()}});
test('D1 one draw, immutable attempt retries same distribution',async()=>{const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'draw-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await scenario(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}});
