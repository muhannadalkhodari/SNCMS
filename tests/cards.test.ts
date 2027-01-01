import {test} from 'node:test';import assert from 'node:assert/strict';
import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';
import {randomHex} from '../src/core/auth/crypto.ts';import {readOwnCard,writeOwnCard,type CardCommand} from '../src/core/robotics/cards.ts';import {stmt,type Database} from '../src/core/db/port.ts';
import {Miniflare} from 'miniflare';import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
export function emptyPayload(slots:('A'|'B'|'SOLO')[]=['A','B']){return {shared:{cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null},teams:slots.map(slot=>({slot,return:'NONE' as const,leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]}))}}
async function scenario(db:Database){
 await migrate(db);const pw=randomHex(16),f=await seedSyntheticRound(db,pw),taskId=f.staff.judgeTaskIds[0]!;
 const ctx=await readOwnCard(db,f.j.principal,taskId);assert.equal(ctx.revision,0);assert.deepEqual(ctx.allowedSlots,['A','B']);
 await assert.rejects(readOwnCard(db,f.c.principal,taskId),/NOT_FOUND/);
 const command:CardCommand={taskId,attemptId:ctx.attemptId,epochId:ctx.epochId,drawId:ctx.drawId,ruleVersionId:ctx.ruleVersionId,expectedRevision:0,commandUuid:crypto.randomUUID(),state:'DRAFT',payload:emptyPayload()};
 const ack=await writeOwnCard(db,f.j.principal,command,'LOCAL');assert.equal(ack.revision,1);assert.equal((await writeOwnCard(db,f.j.principal,command,'LOCAL')).replayed,true);
 await assert.rejects(writeOwnCard(db,f.j.principal,{...command,state:'SUBMITTED'},'LOCAL'),/COMMAND_CONFLICT/);
 await assert.rejects(writeOwnCard(db,f.j.principal,{...command,commandUuid:crypto.randomUUID(),payload:emptyPayload(['A'])},'LOCAL'),/TEAM_SCOPE/);
 await assert.rejects(writeOwnCard(db,f.j.principal,{...command,commandUuid:crypto.randomUUID()},'LOCAL'),/STALE_CARD_REVISION/);
 const next=await writeOwnCard(db,f.j.principal,{...command,commandUuid:crypto.randomUUID(),expectedRevision:1,state:'SUBMITTED'},'LOCAL');assert.equal(next.revision,2);assert.equal(next.preview?.status,'CALCULATED');
 const ctx2=await readOwnCard(db,f.j.principal,taskId);assert.equal(ctx2.state,'SUBMITTED');assert.equal(ctx2.revision,2);
 assert.equal((await db.query(stmt('SELECT COUNT(*) n FROM judge_card_rev')))[0]?.n,2);
 await assert.rejects(db.batch([stmt("UPDATE judge_card_rev SET state='DRAFT'")]),/IMMUTABLE/);
}
test('SQLite immutable single judge card, ownership, stale and idempotent ACK',async()=>{const db=new SqliteDatabase(':memory:');try{await scenario(db)}finally{db.close()}});
test('D1 immutable single judge card, ownership, stale and idempotent ACK',async()=>{const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'card-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await scenario(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}});
