import assert from 'node:assert/strict';
import {test} from 'node:test';
import {SqliteDatabase} from '../src/local/db/sqlite.ts';
import {migrate} from '../src/core/db/migrations.ts';
import {stmt,type Database} from '../src/core/db/port.ts';
import {configureDraftSeason,addRuleDraft,readSeasonConfiguration,type SeasonDraft} from '../src/core/season/configuration.ts';
import {Miniflare} from 'miniflare';
import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
const now='2027-01-01T00:00:00.000Z';
const fixture:SeasonDraft={slug:'test-2027',title:'Synthetic 2027',timezone:'Asia/Damascus',categories:[
  {code:'SCHOOL',label:'School',minRoster:3,maxRoster:6,maxRoundScore:200,ageRule:'synthetic',gradeRule:'synthetic'},
  {code:'UNI',label:'University',minRoster:3,maxRoster:6,maxRoundScore:250,ageRule:'synthetic',gradeRule:'synthetic'}
],competitions:[{type:'ROBOTICS',weightBp:5000,eligibilityFlag:true},{type:'RESEARCH',weightBp:3000,eligibilityFlag:true},{type:'SOCIAL',weightBp:2000,eligibilityFlag:true},{type:'ENGINEERING',weightBp:0,eligibilityFlag:true},{type:'SKILLS',weightBp:0,eligibilityFlag:false}],rule:{version:'draft-v1',sourceDigest:'a'.repeat(64),config:{synthetic:true}}};
async function scenario(db:Database){
  await migrate(db,now);
  const first=await configureDraftSeason(db,fixture,now);
  assert.equal((await readSeasonConfiguration(db,first.id))?.currentRule,null);
  await assert.rejects(db.batch([stmt('INSERT INTO season_current_rule(season_id,rule_version_id) VALUES(?,?)',first.id,first.ruleId)]),/RULE_NOT_APPROVED/);
  // Synthetic-only explicit approval emulates an authorized later workflow.
  await db.batch([stmt("UPDATE rule_version SET approval_status='APPROVED',approved_by=?,approved_at=? WHERE id=?",'synthetic-reviewer',now,first.ruleId),stmt('INSERT INTO season_current_rule(season_id,rule_version_id) VALUES(?,?)',first.id,first.ruleId)]);
  const before=await readSeasonConfiguration(db,first.id);
  const second=await configureDraftSeason(db,{...fixture,slug:'test-2028',title:'Synthetic 2028',categories:fixture.categories.map(c=>({...c,maxRoundScore:c.maxRoundScore+25})),rule:{...fixture.rule,config:{synthetic:true,changed:true}}},now);
  assert.notEqual(second.id,first.id);assert.deepEqual(await readSeasonConfiguration(db,first.id),before);
  const newRule=await addRuleDraft(db,first.id,{...fixture.rule,version:'draft-v2',sourceDigest:'b'.repeat(64)},now);
  assert.equal((await readSeasonConfiguration(db,first.id))?.currentRule,first.ruleId);
  await assert.rejects(db.batch([stmt('UPDATE season_current_rule SET rule_version_id=? WHERE season_id=?',newRule,first.id)]),/RULE_NOT_APPROVED/);
  await assert.rejects(db.batch([stmt('UPDATE rule_version SET config_json=? WHERE id=?','{}',first.ruleId)]),/RULE_IMMUTABLE/);
  await assert.rejects(db.batch([stmt('DELETE FROM rule_version WHERE id=?',first.ruleId)]));
  await assert.rejects(configureDraftSeason(db,fixture,now));
  assert.equal((await db.query(stmt('SELECT id FROM season'))).length,2);
  assert.equal((await readSeasonConfiguration(db,second.id))?.season.event_day1,null);
  await assert.rejects(configureDraftSeason(db,{...fixture,slug:'bad',eventDay1:'2027-02-30'},now),/INVALID_DATES/);
}
test('SQLite draft seasons and immutable rule versions',async()=>{const db=new SqliteDatabase(':memory:');try{await scenario(db)}finally{db.close()}});
test('D1 draft seasons and immutable rule versions',async()=>{
  const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'season-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});
  try{await scenario(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}
});
