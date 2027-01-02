import {test} from 'node:test';import assert from 'node:assert/strict';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';
import {randomHex} from '../src/core/auth/crypto.ts';import {createApp} from '../src/core/app.ts';import {stmt} from '../src/core/db/port.ts';import {readOwnCard} from '../src/core/robotics/cards.ts';import {retryRound} from '../src/core/robotics/draw.ts';
test('lost HTTP response replay, no duplicate revision, void attempt rejects old task; retry retains draw',async()=>{
 const db=new SqliteDatabase(':memory:');try{await migrate(db);const pw=randomHex(16),f=await seedSyntheticRound(db,pw,'SINGLE'),task=f.staff.judgeTaskIds[0]!,origin='http://127.0.0.1:12345';const ctx=await readOwnCard(db,f.j.principal,task);
 const app=createApp({mode:'local',version:'test',auth:{service:f.service,origin,secureCookies:false},robotics:{db,authority:'LOCAL',syntheticOnly:true}});
 const payload={shared:{cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null},teams:['A','B'].map(slot=>({slot,return:'NONE',leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]}))};
 const command={taskId:task,attemptId:ctx.attemptId,drawId:ctx.drawId,ruleVersionId:ctx.ruleVersionId,epochId:ctx.epochId,expectedRevision:0,commandUuid:crypto.randomUUID(),state:'SUBMITTED',payload};
 const request=(body:unknown)=>app.request('/api/v1/robotics/tasks/'+task+'/card/revisions',{method:'POST',headers:{Cookie:'sncms_dev_session='+f.j.token,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
 // Simulate a connection dying after commit: never consume the first ACK body.
 assert.equal((await request(command)).status,201);const repeated=await request(command);assert.equal(repeated.status,200);assert.equal((await repeated.json() as {replayed:boolean}).replayed,true);
 assert.equal((await db.query(stmt('SELECT COUNT(*) n FROM judge_card_rev')))[0]?.n,1);
 assert.equal((await request({...command,state:'DRAFT'})).status,409);
 const retryPath='/api/v1/robotics/tasks/demo-chief-task/attempts/'+ctx.attemptId+'/retry',post=(token:string)=>app.request(retryPath,{method:'POST',headers:{Cookie:'sncms_dev_session='+token,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({reasonCode:'COMMITTEE_REPLAY'})});
 assert.equal((await post(f.j.token)).status,404);const r=await post(f.c.token);assert.equal(r.status,201);const again=await r.json() as {drawId:string;attemptId:string};assert.equal(again.drawId,ctx.drawId);assert.equal((await post(f.c.token)).status,404);
 assert.equal((await db.query<{state:string}>(stmt('SELECT state FROM round_attempt WHERE id=?',again.attemptId)))[0]?.state,'PLANNED');assert.equal((await db.query(stmt('SELECT id FROM round_timing_event WHERE attempt_id=?',again.attemptId))).length,0);
 assert.equal((await request(command)).status,404);assert.equal((await db.query(stmt('SELECT COUNT(*) n FROM judge_card_rev')))[0]?.n,1);
 }finally{db.close()}
});
