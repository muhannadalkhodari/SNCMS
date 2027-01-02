import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime} from '../src/local/demo.ts';import {seedProductDemo} from '../src/local/product-demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {transitionRound} from '../src/core/robotics/timing.ts';import {stmt} from '../src/core/db/port.ts';import {createApp} from '../src/core/app.ts';
test('reception locked roster and original consent, named scoped inspection, no cross-role access or private payload',async()=>{
 const pw=randomHex(16),d=await createDemoRuntime(pw),db=d.db,origin='http://127.0.0.1:5173';
 try{
  await seedProductDemo(db,pw,new Date(),d.registration.keys);
  const app=createApp({mode:'local',version:'test',auth:{service:d.authService,origin,secureCookies:false},product:{db,authority:'LOCAL',syntheticOnly:true,registrationKeys:d.registration.keys}});
  const auth=async(login:string)=>{const r=await d.authService.login('demo.'+login,pw);assert.equal(r.kind,'ok');if(r.kind!=='ok')throw Error();return r.token};
  const reception=await auth('reception'),inspector=await auth('inspector'),judge=await auth('judge');
  const get=(path:string,token:string)=>app.request('/api/v1/product'+path,{headers:{Cookie:'sncms_dev_session='+token}});
  const post=(path:string,body:unknown,token:string)=>app.request('/api/v1/product'+path,{method:'POST',headers:{Origin:origin,Cookie:'sncms_dev_session='+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const j=await d.authService.login('demo.judge',pw);if(j.kind!=='ok')throw Error();
  const unready=(await db.query<{id:string;task_id:string}>(stmt("SELECT a.id,j.task_id FROM round_attempt a JOIN round_judge_assignment j ON j.attempt_id=a.id WHERE a.round_id='product-round-4' AND j.state='ACTIVE'")))[0]!;
  await assert.rejects(transitionRound(db,j.principal,unready.task_id,unready.id,'START','LOCAL',new Date(),true),/ROUND_PREREQUISITES/);
  assert.equal((await db.query(stmt('SELECT id FROM round_timing_event'))).length,0);
  const teams=await get('/checkin?day=1',reception);assert.equal(teams.status,200);assert.equal((await teams.json() as {teams:unknown[]}).teams.length,24);
  const res=await get('/checkin/fiction-team-1?day=1',reception);assert.equal(res.status,200);const detail=await res.json() as {members:{id:string;name:string;state:string;revision:number;kind:string;ordinal:number;consentRevision:number}[]};
  assert.equal(detail.members.length,5);assert.match(detail.members[0]!.name,/عضو تجريبي/);assert.ok(!JSON.stringify(detail).includes('birthDateRaw')&&!JSON.stringify(detail).includes('encrypted_member'));
  const m=detail.members[0]!;
  assert.equal((await get('/checkin/fiction-team-1?day=1',judge)).status,404);
  assert.equal((await post('/operations/attendance/fiction-team-1',{day:1,id:m.id,kind:m.kind,revision:0,state:'PRESENT'},judge)).status,404);
  assert.equal((await post('/operations/attendance/fiction-team-1',{day:1,id:m.id,kind:m.kind,revision:0,state:'PRESENT'},reception)).status,201);
  assert.equal((await post('/operations/attendance/fiction-team-1',{day:1,id:m.id,kind:m.kind,revision:0,state:'ABSENT'},reception)).status,409);
  assert.equal((await post('/operations/original/fiction-team-1',{ordinal:m.ordinal,revision:m.consentRevision,present:true},reception)).status,201);
  assert.equal((await get('/inspection/inspection-task-1',judge)).status,404);
  assert.equal((await get('/inspection/inspection-task-1',inspector)).status,200);
  const record={revision:0,widthMm:300,lengthMm:295,heightMm:298,manualWireless:true,safeObserved:true};
  assert.equal((await post('/operations/inspection/inspection-task-1',record,reception)).status,404);
  const valid=await post('/operations/inspection/inspection-task-1',record,inspector);assert.equal(valid.status,201);assert.equal((await valid.json() as {state:string}).state,'PASS');
  const fail=await post('/operations/inspection/inspection-task-1',{...record,revision:1,widthMm:301},inspector);assert.equal(fail.status,201);assert.equal((await fail.json() as {state:string}).state,'FAIL');
 }finally{db.close()}
});
