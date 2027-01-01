import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDatabase } from '../src/local/db/sqlite.ts';
import { migrate } from '../src/core/db/migrations.ts';
import { stmt, type Database } from '../src/core/db/port.ts';
import { AuthService, provisionUser } from '../src/core/auth/service.ts';
import { permits, canApproveOther } from '../src/core/access/policy.ts';
import { auditInsert } from '../src/core/access/audit.ts';
import { randomHex } from '../src/core/auth/crypto.ts';
import { createApp } from '../src/core/app.ts';
async function contract(db:Database){
  const now=new Date(),at=now.toISOString(),pw=randomHex(16);
  await migrate(db,at);
    const judge=await provisionUser(db,'judge.test',pw,now),other=await provisionUser(db,'other.test',pw,now);
    const season=(id:string)=>stmt('INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES(?,?,?,?,?,?)',id,id,'Synthetic','DRAFT','UTC',at);
    const cat=(id:string,s:string)=>stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',id,s,'SCHOOL','Synthetic',3,6,200,'t','t',at);
    const task=(id:string,season:string,category:string,actor:string)=>stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',id,season,category,'ROBOTICS','ACTIVE',actor,at);
    const grant=(id:string,role:string,actor:string,s:string,c:string|null,t:string|null)=>stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)',id,actor,role,s,c,t,'ACTIVE',at,other);
    await db.batch([season('s1'),season('s2'),cat('c1','s1'),cat('c2','s2'),task('t1','s1','c1',judge),task('t2','s1','c1',other),task('t3','s2','c2',judge),grant('g1','ROBOTICS_JUDGE',judge,'s1','c1','t1'),grant('g2','SYSTEM_ADMIN',other,'s1',null,null),stmt("INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES(?,?,?,?,?,?)",'e1','s1',1,'LOCAL','ACTIVE',at)]);
    await assert.rejects(db.batch([grant('bad','ROBOTICS_JUDGE',judge,'s2','c2','t1')]));
    const service=new AuthService(db),a=await service.login('judge.test',pw),b=await service.login('other.test',pw);
    assert.equal(a.kind,'ok');assert.equal(b.kind,'ok');if(a.kind!=='ok'||b.kind!=='ok')throw Error();
    const scope={seasonId:'s1',categoryId:'c1',taskId:'t1'};
    assert.equal(await permits(db,a.principal,'robotics.submit',scope),true);
    assert.equal(await permits(db,a.principal,'robotics.approve',scope),false);
    assert.equal(await permits(db,b.principal,'robotics.approve',scope),false);
    assert.equal(await permits(db,a.principal,'robotics.submit',{...scope,taskId:'t2'}),false);
    assert.equal(await permits(db,a.principal,'robotics.submit',{seasonId:'s2',categoryId:'c2',taskId:'t3'}),false);
    assert.equal(canApproveOther(judge,a.principal),false);
    await db.batch([stmt('UPDATE scoped_task SET assigned_user_id=? WHERE id=?',other,'t1')]);
    assert.equal(await permits(db,a.principal,'robotics.submit',scope),false);
    await db.batch([stmt('UPDATE scoped_task SET assigned_user_id=? WHERE id=?',judge,'t1')]);
    const app=createApp({mode:'local',version:'test',auth:{service,origin:'https://example.invalid',secureCookies:true}});
    const headers={Cookie:'__Host-sncms_session='+a.token};
    assert.equal((await app.request('/api/v1/auth/tasks/t1',{headers})).status,200);
    assert.equal((await app.request('/api/v1/auth/tasks/t2',{headers})).status,404);
    const list=await app.request('/api/v1/auth/tasks?season=s1',{headers});
    assert.deepEqual((await list.json() as {tasks:{id:string}[]}).tasks.map(t=>t.id),['t1']);
    assert.equal((await app.request('/api/v1/auth/tasks/t1')).status,401);
    const input={seasonId:'s1',epochId:'e1',actorId:other,action:'ROLE_REVOKE',targetKind:'ROLE_GRANT',targetId:'g1',priorRevision:null,newRevision:null,reasonCode:'TEST',at};
    const event=await auditInsert(input);
    await assert.rejects(db.batch([event,stmt("UPDATE role_assignment SET state='BAD' WHERE id='g1'")]));
    assert.equal((await db.query(stmt('SELECT id FROM audit_event'))).length,0);
    await db.batch([stmt("UPDATE role_assignment SET state='REVOKED' WHERE id='g1'"),event]);
    assert.equal((await db.query(stmt('SELECT id FROM audit_event'))).length,1);
    assert.equal((await app.request('/api/v1/auth/tasks/t1',{headers})).status,404);
    await assert.rejects(db.batch([stmt('DELETE FROM audit_event')]),/AUDIT_APPEND_ONLY/);
    await assert.rejects(db.batch([stmt("UPDATE audit_event SET reason_code='ALTERED'")]),/AUDIT_APPEND_ONLY/);
}
test('SQLite scoped roles, IDOR, audit',async()=>{const db=new SqliteDatabase(':memory:');try{await contract(db)}finally{db.close()}});

import { Miniflare } from 'miniflare';
import { D1DatabaseAdapter, type D1Binding } from '../src/worker/db/d1.ts';
test('D1 scoped roles, IDOR, audit',async()=>{
  const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'rbac-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});
  try{await contract(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}
});
