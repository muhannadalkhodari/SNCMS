import {reconcileReturn} from '../src/core/sync/reconcile.ts';
import {test} from 'node:test';import assert from 'node:assert/strict';import {migrate} from '../src/core/db/migrations.ts';import {stmt,type Database} from '../src/core/db/port.ts';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';import {provisionUser,AuthService} from '../src/core/auth/service.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {freezeAuthority,sealHandoff,acceptHandoff} from '../src/core/sync/authority.ts';import {readOwnCard,writeOwnCard,type CardCommand} from '../src/core/robotics/cards.ts';import {Miniflare} from 'miniflare';import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
async function scenario(source:Database,target:Database){
 await migrate(source);await migrate(target);const pw=randomHex(16),f=await seedSyntheticRound(source,pw,'SINGLE','RUNNING'),sys=await provisionUser(source,'demo.sys',pw),at=new Date().toISOString();
 await source.batch([stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)','sys-grant',sys,'SYSTEM_ADMIN',f.season,'ACTIVE',at,sys)]);
 const login=await f.service.login('demo.sys',pw);if(login.kind!=='ok')throw Error();
 const input={seasonId:f.season,epochId:'demo-robot-epoch',source:'LOCAL' as const,target:'CLOUD' as const,decisionRef:'test_transfer'};
 await assert.rejects(freezeAuthority(source,f.j.principal,input),/HANDOFF_SCOPE/);
 await assert.rejects(freezeAuthority(source,login.principal,input)); // running round
 const context=await readOwnCard(source,f.j.principal,f.staff.judgeTaskIds[0]!);
 await source.batch([stmt("UPDATE round_attempt SET state='ENDED' WHERE id=?",context.attemptId),stmt("UPDATE round SET state='ENDED' WHERE id='demo-round'")]);
 const payload={shared:{cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null},teams:['A','B'].map(slot=>({slot,return:'NONE',leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]}))};
 const command:CardCommand={taskId:context.taskId,attemptId:context.attemptId,epochId:context.epochId,drawId:context.drawId,ruleVersionId:context.ruleVersionId,expectedRevision:0,commandUuid:crypto.randomUUID(),state:'SUBMITTED',payload};
 await writeOwnCard(source,f.j.principal,command,'LOCAL');
 const frozen=await freezeAuthority(source,login.principal,input);assert.equal((await source.query(stmt("SELECT id FROM authority_epoch WHERE state='ACTIVE'"))).length,0);
 await assert.rejects(writeOwnCard(source,f.j.principal,{...command,commandUuid:crypto.randomUUID(),expectedRevision:1},'LOCAL'),/NOT_FOUND|EPOCH|AUTHORITY/);
 await assert.rejects(source.batch([stmt("UPDATE authority_epoch SET state='ACTIVE',ended_at=NULL WHERE id=?",input.epochId)]),/IMMUTABLE/);
 const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']),pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const envelope=await sealHandoff(source,login.principal,frozen.id,key,pair.privateKey);assert.doesNotMatch(JSON.stringify(envelope),/demo\.judge|Synthetic|password_hash|token_hash/);
 const damaged={...envelope,ciphertext:envelope.ciphertext.slice(0,-2)+(envelope.ciphertext.endsWith('aa')?'bb':'aa')};
 await assert.rejects(acceptHandoff(target,damaged,'CLOUD',key,pair.publicKey),/SIGNATURE/);
 assert.equal((await target.query(stmt('SELECT id FROM season'))).length,0);
 await assert.rejects(acceptHandoff(target,envelope,'LOCAL',key,pair.publicKey),/WRONG_TARGET/);
 const accepted=await acceptHandoff(target,envelope,'CLOUD',key,pair.publicKey);assert.equal(accepted.epochId,frozen.nextEpochId);assert.equal(accepted.replayed,false);
 assert.equal((await acceptHandoff(target,envelope,'CLOUD',key,pair.publicKey)).replayed,true);
 assert.equal((await target.query(stmt("SELECT id FROM authority_epoch WHERE state='ACTIVE' AND authority='CLOUD'"))).length,1);
 assert.equal((await target.query(stmt('SELECT id FROM judge_card_rev'))).length,1);
 assert.equal((await target.query(stmt('SELECT id FROM session'))).length,0);
 const nextAuth=new AuthService(target);assert.equal((await nextAuth.login('demo.judge',pw)).kind,'ok');
 const sysLogin=await nextAuth.login('demo.sys',pw);if(sysLogin.kind!=='ok')throw Error();
 const returned=await freezeAuthority(target,sysLogin.principal,{seasonId:f.season,epochId:frozen.nextEpochId,source:'CLOUD',target:'LOCAL',decisionRef:'test_return'});
 const packet=await sealHandoff(target,sysLogin.principal,returned.id,key,pair.privateKey),staging=new SqliteDatabase(':memory:');
 try{await migrate(staging);await acceptHandoff(staging,packet,'LOCAL',key,pair.publicKey);
  const report=await reconcileReturn(source,staging,f.season,returned.nextEpochId);assert.equal(report.nextEpoch,3);assert.equal(report.counts.judge_card_rev?.prior,1);assert.equal(report.counts.judge_card_rev?.returned,1);
  await assert.rejects(reconcileReturn(source,staging,f.season,'wrong'),/EPOCH/);
  await staging.batch([stmt("UPDATE team SET initial_name='Synthetic changed without revision' WHERE id='demo-robo-a'")]);
  await assert.rejects(reconcileReturn(source,staging,f.season,returned.nextEpochId),/SAME_REVISION_CONFLICT/);
  assert.equal((await source.query(stmt("SELECT id FROM authority_epoch WHERE state='ACTIVE'"))).length,0);
 }finally{staging.close()}

}
test('SQLite to SQLite freeze, authenticated encrypted transfer, exactly once acceptance',async()=>{const a=new SqliteDatabase(':memory:'),b=new SqliteDatabase(':memory:');try{await scenario(a,b)}finally{a.close();b.close()}});
test('SQLite to actual D1 simulator, old authority rejected and accepted card preserved',async()=>{const source=new SqliteDatabase(':memory:'),mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'authority-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await scenario(source,new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{source.close();await mf.dispose()}});
