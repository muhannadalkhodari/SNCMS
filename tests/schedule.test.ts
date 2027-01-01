import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildPairs,proposeSchedule,validateSchedule,supportPair,schedulePairs,type ScheduleTeam,type TimeSlot} from '../src/core/robotics/scheduling.ts';
const teams=(n:number,categoryId='c')=>Array.from({length:n},(_,i)=>({id:categoryId+'-'+i,categoryId}));
const slots=(n:number)=>Array.from({length:n},(_,i)=>({id:'slot'+i,resourceId:'field',startsAt:new Date(Date.UTC(2027,2,28)+i*180_000).toISOString(),endsAt:new Date(Date.UTC(2027,2,28)+i*180_000+150_000).toISOString()}));
test('pairing 2/3/4/5/39/40/41 without cap, 4 counted rounds, no repeated alliances when feasible',async()=>{
 for(const n of [2,3,4,5,39,40,41]){
 const a=await buildPairs(teams(n),'fixture-seed'),b=await buildPairs(teams(n),'fixture-seed');assert.deepEqual(a,b);assert.equal(a.pairs.length,2*n);
 const counts=new Map<string,number>(),pairs=new Set<string>();
 for(const p of a.pairs){assert.notEqual(p.teamA,p.teamB);assert.equal(p.kind,'NORMAL');for(const id of [p.teamA,p.teamB])counts.set(id,(counts.get(id)??0)+1);pairs.add([p.teamA,p.teamB].sort().join(':'))}
 assert.equal(counts.size,n);assert.ok([...counts.values()].every(n=>n===4));if(n>=5)assert.equal(pairs.size,a.pairs.length);
 const plan=await proposeSchedule(teams(n),slots(n*4),[],'fixture-seed');
 assert.equal(plan.matches.length,2*n);assert.deepEqual(validateSchedule(plan.matches,[],0),[]);
 }
 const lone=await buildPairs(teams(1),'fixture');assert.equal(lone.unpairedTeams.length,1);
});
test('support only fifth helper round, blocked resources and no overlaps',async()=>{
 const a:ScheduleTeam={id:'a',categoryId:'c'},b:ScheduleTeam={id:'b',categoryId:'c'};
 const support=supportPair(a,b,{needingCounted:3,helperCounted:4,helperSupport:0});
 assert.deepEqual([support.countA,support.countB],[true,false]);
 assert.throws(()=>supportPair(a,b,{needingCounted:4,helperCounted:4,helperSupport:0}));
 assert.throws(()=>supportPair(a,b,{needingCounted:3,helperCounted:4,helperSupport:1}));
 const first=slots(4),busy=[{resourceId:'field',startsAt:first[0]!.startsAt,endsAt:first[0]!.endsAt}];
 const plan=schedulePairs([support],first,busy,0);assert.equal(plan.matches[0]?.slot.id,first[1]?.id);
 const conflict=[{...support,slot:first[0]!},{...support,slot:first[0]!}];assert.ok(validateSchedule(conflict,[],0).includes('RESOURCE_CONFLICT'));
 const scarce=await proposeSchedule(teams(5),slots(3),[],'fixture');assert.ok(scarce.unresolved.length>0);
});
import {SqliteDatabase} from '../src/local/db/sqlite.ts';
import {migrate} from '../src/core/db/migrations.ts';
import {stmt,type Database} from '../src/core/db/port.ts';
import {storeDraftSchedule} from '../src/core/robotics/schedule-store.ts';
import {Miniflare} from 'miniflare';
import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
async function persist(db:Database){
 const at='2027-01-01T00:00:00.000Z',members=teams(5);
 await migrate(db,at);
 await db.batch([stmt('INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES(?,?,?,?,?,?)','s','synthetic','Test','DRAFT','UTC',at),stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','c','s','SCHOOL','Test',3,6,200,'t','t',at),stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','r','s','fixture','synthetic','{}','APPROVED','synthetic',at,at),stmt('INSERT INTO venue_resource(id,season_id,type,label,capacity,active) VALUES(?,?,?,?,?,?)','field','s','FIELD','Synthetic field',1,1),...members.map(t=>stmt('INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)',t.id,'s','c',t.id,'Synthetic team',t.id,3,'ACCEPTED',at))]);
 const proposal=await proposeSchedule(members,slots(14),[],'fixture');const record=await storeDraftSchedule(db,'s','r',proposal,[],0,at);
 assert.equal(record.state,'DRAFT');assert.equal((await db.query(stmt('SELECT id FROM round'))).length,10);
 assert.ok((await db.query(stmt('SELECT team_id,SUM(count_in_ranking) n FROM round_slot GROUP BY team_id'))).every(r=>r.n===4));
 const bad={...proposal,matches:[{...proposal.matches[0]!,categoryId:'missing'}]};
 await assert.rejects(storeDraftSchedule(db,'s','r',bad,[],0,at));
 assert.equal((await db.query(stmt('SELECT id FROM schedule_proposal'))).length,1);
}
test('SQLite draft schedule persisted with scope and rollback',async()=>{const db=new SqliteDatabase(':memory:');try{await persist(db)}finally{db.close()}});
test('D1 draft schedule persisted with scope and rollback',async()=>{const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'schedule-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await persist(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}});
