import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { SqliteDatabase } from '../src/local/db/sqlite.ts';
import { D1DatabaseAdapter, type D1Binding } from '../src/worker/db/d1.ts';
import { migrate, rollbackSynthetic } from '../src/core/db/migrations.ts';
import { stmt, type Database } from '../src/core/db/port.ts';
const now='2027-01-01T00:00:00.000Z';
async function contract(db:Database) {
  assert.equal(await migrate(db,now),44);
  assert.equal(await migrate(db,now),44);
  assert.equal((await db.query(stmt('SELECT * FROM schema_migration'))).length,44);
  await db.batch([stmt("INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES (?,?,?,?,?,?)",'s1','synthetic','Synthetic','DRAFT','UTC',now)]);
  const category=stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)','c1','s1','SCHOOL','Synthetic',3,6,200,'test','test',now);
  await db.batch([category]);
  await assert.rejects(db.batch([category]));
  await assert.rejects(db.batch([stmt("INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",'c2','missing','UNI','Synthetic',3,6,250,'test','test',now)]));
  const epoch=(id:string,n:number)=>stmt("INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES (?,?,?,?,?,?)",id,'s1',n,'LOCAL','ACTIVE',now);
  await assert.rejects(db.batch([epoch('e1',1),epoch('e2',2)]));
  assert.equal((await db.query(stmt('SELECT * FROM authority_epoch'))).length,0,'atomic rollback');
  await db.batch([epoch('e1',1)]);
  await db.batch([stmt("UPDATE authority_epoch SET state='CLOSED',ended_at=? WHERE id=?",now,'e1'),epoch('e2',2)]);
  const active=await db.query(stmt("SELECT id FROM authority_epoch WHERE state='ACTIVE'"));
  assert.deepEqual(active.map(x=>({...x})),[{id:'e2'}]);
  await db.batch([stmt("UPDATE schema_migration SET checksum='tampered' WHERE version=1")]);
  await assert.rejects(migrate(db),/MIGRATION_HISTORY_MISMATCH/);
}
async function rollback(db:Database){
  await migrate(db,now);
  await rollbackSynthetic(db,44,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,43,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,42,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,41,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,40,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,39,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,38,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,37,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,36,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,35,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,34,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,33,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,32,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,31,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,30,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,29,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,28,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,27,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,26,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,25,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,24,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,23,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,22,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,21,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,20,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,19,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,18,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,17,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,16,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,15,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,14,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,13,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,12,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,11,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,10,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,9,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,8,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,7,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,6,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,5,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,4,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,3,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,2,'DISPOSABLE_SYNTHETIC_DATABASE');
  await rollbackSynthetic(db,1,'DISPOSABLE_SYNTHETIC_DATABASE');
  assert.equal((await db.query(stmt('SELECT * FROM schema_migration'))).length,0);
  await assert.rejects(db.query(stmt('SELECT * FROM season')));
  assert.equal(await migrate(db,now),44);
}
test('SQLite migration, integrity, transaction rollback',async()=>{const db=new SqliteDatabase(':memory:');try{await contract(db)}finally{db.close()}});
test('SQLite isolated schema rollback and reapply',async()=>{const db=new SqliteDatabase(':memory:');try{await rollback(db)}finally{db.close()}});
async function withD1(run:(db:Database)=>Promise<void>){
  const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'db-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});
  try{
    const binding=await mf.getD1Database('DB');
    await run(new D1DatabaseAdapter(binding as unknown as D1Binding));
  }finally{await mf.dispose()}
}
test('D1 migration, integrity, transaction rollback',()=>withD1(contract));
test('D1 isolated schema rollback and reapply',()=>withD1(rollback));
