import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SqliteDatabase} from '../src/local/db/sqlite.ts';
import {migrate} from '../src/core/db/migrations.ts';
import {seedSyntheticRound} from '../src/local/robotics-demo.ts';
import {randomHex} from '../src/core/auth/crypto.ts';
import {stmt} from '../src/core/db/port.ts';
import {transitionRound} from '../src/core/robotics/timing.ts';
import {displayProjection} from '../src/core/robotics/display.ts';
import {createApp} from '../src/core/app.ts';
import {writeOwnCard,readOwnCard} from '../src/core/robotics/cards.ts';
import {refreshReconciliation} from '../src/core/robotics/reconciliation.ts';
import {approveRound} from '../src/core/robotics/approval.ts';

test('manual start, no wall-clock auto-start; unauthorized and duplicate start, shared timer, publication window',async()=>{
 const db=new SqliteDatabase(':memory:');
 try{
  await migrate(db);const pw=randomHex(16),f=await seedSyntheticRound(db,pw,'SINGLE','PLANNED');
  const now=new Date(),task=f.staff.judgeTaskIds[0]!,attempt=f.draw.attemptId,origin='http://127.0.0.1:5173';
  await db.batch([stmt("UPDATE season SET status='ACTIVE' WHERE id=?",f.season),stmt('UPDATE schedule_slot SET starts_at=?,ends_at=? WHERE id=?',new Date(now.getTime()-900000).toISOString(),new Date(now.getTime()-700000).toISOString(),'demo-slot')]);
  const at=(n:number)=>new Date(now.getTime()+n);
  const view=async(n:number)=>displayProjection(db,at(n));
  assert.equal((await view(0)).halls[0]!.state,'NEXT');
  assert.equal((await view(3600000)).halls[0]!.state,'NEXT');
  await assert.rejects(transitionRound(db,f.c.principal,'demo-chief-task',attempt,'START','LOCAL',now),/NOT_FOUND/);
  await assert.rejects(transitionRound(db,f.j.principal,task,attempt,'START','CLOUD',now),/NOT_FOUND/);
  const app=createApp({mode:'local',version:'test',auth:{service:f.service,origin,secureCookies:false},robotics:{db,authority:'LOCAL',syntheticOnly:true}});
  const anon=await app.request('/api/v1/robotics/public/displays');assert.equal(anon.status,200);
  assert.equal((await app.request('/api/v1/robotics/tasks/'+task+'/attempts/'+attempt+'/start',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'})).status,401);
  const begin=await transitionRound(db,f.j.principal,task,attempt,'START','LOCAL',now);
  assert.equal(begin.startedAt,now.toISOString());assert.equal(begin.durationMs,150000);
  const repeat=await transitionRound(db,f.j.principal,task,attempt,'START','LOCAL',at(1000));assert.equal(repeat.startedAt,begin.startedAt);assert.equal(repeat.replayed,true);
  assert.equal((await view(149999)).halls[0]!.state,'LIVE');
  assert.equal((await view(150000)).halls[0]!.state,'REVIEW');
  await assert.rejects(transitionRound(db,f.j.principal,task,attempt,'END','LOCAL',at(149999)),/ROUND_NOT_READY/);
  await transitionRound(db,f.j.principal,task,attempt,'END','LOCAL',at(150000));
  const ctx=await readOwnCard(db,f.j.principal,task);
  const payload={shared:{cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null},teams:ctx.allowedSlots.map(slot=>({slot,return:'NONE',leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]}))};
  // Use actual timestamps within session validity. The simulated duration does not fabricate a start.
  await writeOwnCard(db,f.j.principal,{taskId:task,attemptId:attempt,drawId:ctx.drawId,ruleVersionId:ctx.ruleVersionId,epochId:ctx.epochId,expectedRevision:0,commandUuid:crypto.randomUUID(),state:'SUBMITTED',payload},'LOCAL',at(151000));
  const m=await refreshReconciliation(db,f.c.principal,'demo-chief-task',attempt,'LOCAL',at(151500));
  assert.equal(m.status,'MATCHED');assert.equal((await view(151500)).halls[0]!.state,'REVIEW');
  await approveRound(db,f.c.principal,'demo-chief-task',attempt,{matchId:m.matchId!,matchRevision:m.revision!,inputDigest:m.inputDigest,expectedApprovalRevision:0,reasonCode:'TEST_REVIEW',announce:true},'LOCAL',at(152000));
  assert.equal((await view(152001)).halls[0]!.state,'RESULT');
  const result=await view(331999);assert.equal(result.halls[0]!.state,'RESULT');assert.equal(result.halls[0]!.round!.teams.every(t=>typeof t.score==='number'),true);
  assert.equal((await view(332000)).halls[0]!.state,'CLOSED');
  assert.equal((await view(752000)).board.length,0);
  const json=JSON.stringify(result);for(const forbidden of [f.j.principal.userId,attempt,ctx.epochId,task,ctx.ruleVersionId,ctx.drawId])assert.ok(!json.includes(forbidden));
  assert.equal((await db.query(stmt('SELECT * FROM round_timing_event'))).length,2);
 }finally{db.close()}
});
