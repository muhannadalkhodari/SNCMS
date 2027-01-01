import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SqliteDatabase} from '../src/local/db/sqlite.ts';
import {migrate} from '../src/core/db/migrations.ts';
import {stmt,type Database} from '../src/core/db/port.ts';
import {AuthService,provisionUser} from '../src/core/auth/service.ts';
import {randomHex} from '../src/core/auth/crypto.ts';
import {recordSubmission,verifySubmission,latestValidSubmission} from '../src/core/operations/submissions.ts';
import {addMilestone} from '../src/core/operations/milestones.ts';
import {Miniflare} from 'miniflare';
import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
async function scenario(db:Database){
 const now=new Date(),at=now.toISOString(),pw=randomHex(16);await migrate(db,at);
 const delivery=await provisionUser(db,'delivery.test',pw),admin=await provisionUser(db,'admin.test',pw),service=new AuthService(db);
 await db.batch([stmt('INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES(?,?,?,?,?,?)','s','test','Test','DRAFT','Asia/Damascus',at),stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','c','s','SCHOOL','Synthetic',3,6,200,'t','t',at),stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','r','s','fixture','synthetic','{}','APPROVED',admin,at,at),stmt('INSERT INTO season_current_rule(season_id,rule_version_id) VALUES(?,?)','s','r'),stmt('INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES(?,?,?,?,?,?)','e','s',1,'LOCAL','ACTIVE',at),stmt('INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)','t','s','c','T-test','Test','test',3,'ACCEPTED',at),...[[delivery,'DELIVERY'],[admin,'SEASON_ADMIN']].map(([u,r],i)=>stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','g'+i,u!,r!,'s','c','ACTIVE',at,admin))]);
 const d=await service.login('delivery.test',pw),a=await service.login('admin.test',pw);if(d.kind!=='ok'||a.kind!=='ok')throw Error();
 // Synthetic cutoffs in the past so timestamps can be verified without advancing the live clock.
 const cut=await addMilestone(db,{seasonId:'s',categoryId:null,ruleVersionId:'r',kind:'SOCIAL_C1',localWallTime:'2026-01-01T00:00:00',dayRelative:null},at);
 await addMilestone(db,{seasonId:'s',categoryId:null,ruleVersionId:'r',kind:'DAY1_END',localWallTime:'2026-01-10T18:00:00',dayRelative:'DAY1_END'},at);
 assert.ok(cut.atUtc);await assert.rejects(db.batch([stmt("UPDATE milestone SET at_utc=NULL WHERE id=?",cut.id)]),/IMMUTABLE/);
 const input={teamId:'t',kind:'SOCIAL_C1' as const,expectedRevision:0,epochId:'e',sourceAt:'2025-12-31T20:00:00.000Z',timeProvenance:'PROVIDER_VERIFIED' as const,fileId:null,links:['https://example.invalid/test'],evidenceRef:'synthetic'};
 await assert.rejects(recordSubmission(db,a.principal,input,'LOCAL'),/NOT_FOUND/);
 await assert.rejects(recordSubmission(db,d.principal,input,'CLOUD'));
 const first=await recordSubmission(db,d.principal,input,'LOCAL');
 await assert.rejects(recordSubmission(db,d.principal,input,'LOCAL'),/STALE_SUBMISSION/);
 const ver={revisionId:first.revisionId,expectedRevision:0,epochId:'e',accessibility:'VALID' as const,boundary:'EXCLUSIVE' as const,reasonCode:'VERIFIED'};
 assert.equal((await verifySubmission(db,a.principal,ver,'LOCAL')).status,'ON_TIME');
 const second=await recordSubmission(db,d.principal,{...input,expectedRevision:1,sourceAt:'2026-01-01T00:00:00.000Z'},'LOCAL');
 assert.equal((await verifySubmission(db,a.principal,{...ver,revisionId:second.revisionId,accessibility:'INVALID'},'LOCAL')).completionCandidate,false);
 assert.equal((await latestValidSubmission(db,first.submissionId))?.id,first.revisionId);
 const late=await verifySubmission(db,a.principal,{...ver,revisionId:second.revisionId,expectedRevision:1},'LOCAL');assert.equal(late.status,'LATE_24H');
 assert.equal((await latestValidSubmission(db,first.submissionId))?.number,2);
 await assert.rejects(db.batch([stmt('DELETE FROM submission_rev')]),/IMMUTABLE/);
 assert.equal((await db.query(stmt('SELECT id FROM audit_event'))).length,5);
}
test('SQLite submission revision history, time verification, role and authority',async()=>{const db=new SqliteDatabase(':memory:');try{await scenario(db)}finally{db.close()}});
test('D1 submission revision history, time verification, role and authority',async()=>{const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'submission-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await scenario(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}});
