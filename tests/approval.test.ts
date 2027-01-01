import {test} from 'node:test';import assert from 'node:assert/strict';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';
import {randomHex} from '../src/core/auth/crypto.ts';import {readOwnCard,writeOwnCard,type CardCommand} from '../src/core/robotics/cards.ts';import {refreshReconciliation} from '../src/core/robotics/reconciliation.ts';import {approveRound,requestCorrection,readEffectiveRoundScore,chiefRoundContext} from '../src/core/robotics/approval.ts';import {stmt,type Database} from '../src/core/db/port.ts';import {Miniflare} from 'miniflare';import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
const payload=(slot:'A'|'B',ret:'NONE'|'FULL'='NONE')=>({shared:{cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null},teams:[{slot,return:ret,leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]}]});
async function scenario(db:Database){
 await migrate(db);const pw=randomHex(16),f=await seedSyntheticRound(db,pw,'DUAL'),b=await f.service.login('demo.judgeb',pw);if(b.kind!=='ok')throw Error();
 const a=await readOwnCard(db,f.j.principal,f.staff.judgeTaskIds[0]!),bc=await readOwnCard(db,b.principal,f.staff.judgeTaskIds[1]!);
 const cmd=(c:typeof a,slot:'A'|'B',rev:number,ret:'NONE'|'FULL'='NONE'):CardCommand=>({taskId:c.taskId,attemptId:c.attemptId,epochId:c.epochId,drawId:c.drawId,ruleVersionId:c.ruleVersionId,expectedRevision:rev,commandUuid:crypto.randomUUID(),state:'SUBMITTED',payload:payload(slot,ret)});
 const input=(m:Awaited<ReturnType<typeof refreshReconciliation>>,expectedApprovalRevision:number)=>({matchId:m.matchId!,matchRevision:m.revision!,inputDigest:m.inputDigest,reasonCode:'TEST_REVIEW',expectedApprovalRevision});
 await writeOwnCard(db,f.j.principal,cmd(a,'A',0),'LOCAL');
 const chiefBefore=await chiefRoundContext(db,f.c.principal,'demo-chief-task','LOCAL');assert.equal(chiefBefore.evidence,null);
 const pending=await refreshReconciliation(db,f.c.principal,'demo-chief-task',a.attemptId,'LOCAL');await assert.rejects(approveRound(db,f.c.principal,'demo-chief-task',a.attemptId,input(pending,0),'LOCAL'),/MATCH_NOT_CURRENT/);
 assert.equal(await readEffectiveRoundScore(db,a.attemptId),null);
 await writeOwnCard(db,b.principal,cmd(bc,'B',0),'LOCAL');
 const matched=await refreshReconciliation(db,f.c.principal,'demo-chief-task',a.attemptId,'LOCAL');
 await assert.rejects(approveRound(db,f.j.principal,a.taskId,a.attemptId,input(matched,0),'LOCAL'),/NOT_FOUND/);
 const approved=await approveRound(db,f.c.principal,'demo-chief-task',a.attemptId,input(matched,0),'LOCAL');assert.equal(approved.scoreCount,2);assert.deepEqual((await readEffectiveRoundScore(db,a.attemptId))?.map(r=>r.score),[0,0]);
 await assert.rejects(writeOwnCard(db,f.j.principal,cmd(a,'A',1,'FULL'),'LOCAL'),/CORRECTION_REQUIRED/);
 await assert.rejects(requestCorrection(db,f.c.principal,'demo-chief-task',a.attemptId,{reasonCode:'VIDEO_REVIEW',decisionRef:'R1',reviewedOutsideSystem:false,expectedApprovalRevision:1},'LOCAL'),/OUTSIDE_REVIEW_REQUIRED/);
 await requestCorrection(db,f.c.principal,'demo-chief-task',a.attemptId,{reasonCode:'VIDEO_REVIEW',decisionRef:'R1-test',reviewedOutsideSystem:true,expectedApprovalRevision:1},'LOCAL');
 assert.equal(await readEffectiveRoundScore(db,a.attemptId),null);
 await writeOwnCard(db,f.j.principal,cmd(a,'A',1,'FULL'),'LOCAL');
 await assert.rejects(approveRound(db,f.c.principal,'demo-chief-task',a.attemptId,input(matched,1),'LOCAL'),/MATCH_NOT_CURRENT/);
 const newMatch=await refreshReconciliation(db,f.c.principal,'demo-chief-task',a.attemptId,'LOCAL');const approved2=await approveRound(db,f.c.principal,'demo-chief-task',a.attemptId,input(newMatch,1),'LOCAL');assert.notEqual(approved.approvalId,approved2.approvalId);
 assert.deepEqual((await readEffectiveRoundScore(db,a.attemptId))?.map(r=>r.score),[10,0]);assert.equal((await db.query(stmt('SELECT COUNT(*) n FROM round_score_rev')))[0]?.n,4);
 await assert.rejects(db.batch([stmt('UPDATE round_score_rev SET score=9')]),/IMMUTABLE/);
}
test('SQLite chief exact refs, no approval pending or stale, correction retains both prior scores',async()=>{const db=new SqliteDatabase(':memory:');try{await scenario(db)}finally{db.close()}});
test('D1 chief exact refs, no approval pending or stale, correction retains both prior scores',async()=>{const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'approval-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await scenario(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}});
