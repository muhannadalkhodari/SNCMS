import {test} from 'node:test';import assert from 'node:assert/strict';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';
import {randomHex} from '../src/core/auth/crypto.ts';import {readOwnCard,writeOwnCard,type CardCommand} from '../src/core/robotics/cards.ts';import {refreshReconciliation,readReconciliation} from '../src/core/robotics/reconciliation.ts';import {stmt,type Database} from '../src/core/db/port.ts';import {Miniflare} from 'miniflare';import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
const empty=(slot:'A'|'B')=>({shared:{cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null},teams:[{slot,return:'NONE' as const,leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]}]});
async function scenario(db:Database){
 await migrate(db);const password=randomHex(16),f=await seedSyntheticRound(db,password,'DUAL'),b=await f.service.login('demo.judgeb',password),cam=await f.service.login('demo.camera',password);if(b.kind!=='ok'||cam.kind!=='ok')throw Error();
 const at=f.staff.judgeTaskIds[0]!,bt=f.staff.judgeTaskIds[1]!,a=await readOwnCard(db,f.j.principal,at),bc=await readOwnCard(db,b.principal,bt);
 const command=(c:typeof a,payload:unknown,expectedRevision:number):CardCommand=>({taskId:c.taskId,attemptId:c.attemptId,drawId:c.drawId,ruleVersionId:c.ruleVersionId,epochId:c.epochId,expectedRevision,commandUuid:crypto.randomUUID(),state:'SUBMITTED',payload});
 // Same score (0) but a zero placement differs in raw facts.
 await writeOwnCard(db,f.j.principal,command(a,empty('A'),0),'LOCAL');
 const pending=await refreshReconciliation(db,f.j.principal,at,a.attemptId,'LOCAL');assert.equal(pending.status,'PENDING');assert.deepEqual(pending.missing,['B']);assert.equal(pending.breakdown,null);
 await assert.rejects(readOwnCard(db,b.principal,at),/NOT_FOUND/);
 await assert.rejects(readReconciliation(db,cam.principal,f.staff.cameraTaskId,a.attemptId,'LOCAL'),/NOT_FOUND/);
 const different=empty('B');different.shared.animals.observations.push({type:'GREEN',location:'OUTSIDE',placement:'ZERO',count:1} as never);
 await writeOwnCard(db,b.principal,command(bc,different,0),'LOCAL');
 const conflict=await refreshReconciliation(db,b.principal,bt,a.attemptId,'LOCAL');assert.equal(conflict.status,'CONFLICT');assert.ok(conflict.differences.some(x=>x.startsWith('animals.observations')));
 assert.equal(conflict.breakdown,null);
 await writeOwnCard(db,b.principal,command(bc,empty('B'),1),'LOCAL');
 const matched=await refreshReconciliation(db,b.principal,bt,a.attemptId,'LOCAL');assert.equal(matched.status,'MATCHED');assert.equal(matched.breakdown?.length,2);assert.ok(matched.matchId!==conflict.matchId);
 // Correct A after match changes reference, not overwrite.
 await writeOwnCard(db,f.j.principal,command(a,empty('A'),1),'LOCAL');
 const refreshed=await refreshReconciliation(db,f.j.principal,at,a.attemptId,'LOCAL');assert.equal(refreshed.status,'MATCHED');assert.ok(refreshed.inputDigest!==matched.inputDigest);
 assert.equal((await db.query(stmt('SELECT COUNT(*) n FROM shared_match_rev')))[0]?.n,4);
}
test('SQLite dual independent raw disagreement and current revision match',async()=>{const db=new SqliteDatabase(':memory:');try{await scenario(db)}finally{db.close()}});
test('D1 dual independent raw disagreement and current revision match',async()=>{const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'match-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await scenario(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}});
