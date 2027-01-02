import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime} from '../src/local/demo.ts';import {seedProductDemo} from '../src/local/product-demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {stmt} from '../src/core/db/port.ts';
import {prepareRoundStaff,drawForTask,assignProductStaff,staffingDetails} from '../src/core/product/staffing.ts';
test('manager assigns preparation, judge draws once, chief assigns two independent judges, no timing auto-start',async()=>{
 const pw=randomHex(16),demo=await createDemoRuntime(pw),db=demo.db;
 try{
  await seedProductDemo(db,pw);
  const principal=async(login:string)=>{const r=await demo.authService.login('demo.'+login,pw);if(r.kind!=='ok')throw Error();return r.principal};
  const manager=await principal('manager'),judge=await principal('judge'),judgeb=await principal('judgeb'),chief=await principal('chief'),camera=await principal('camera');
  const start=new Date(Date.now()+48*3600000).toISOString(),end=new Date(Date.parse(start)+600000).toISOString();
  await db.batch([stmt('INSERT INTO schedule_slot VALUES(?,?,?,?,?,?,?)','new-slot','demo-season','product-hall-1','product-plan',start,end,'ACTIVE'),stmt('INSERT INTO round VALUES(?,?,?,?,?,?,?)','new-round','demo-season','demo-SCHOOL','new-slot','NORMAL',25,'PLANNED'),...[[0,'A'],[1,'B']].map(([i,side])=>stmt('INSERT INTO round_slot VALUES(?,?,?,?,?,?,?)',crypto.randomUUID(),'demo-season','demo-SCHOOL','new-round',String(side),'fiction-team-'+i,1))]);
  assert.equal((await staffingDetails(db,manager,'new-round')).canPrepare,true);
  await assert.rejects(prepareRoundStaff(db,judge,'new-round',{judgeId:judge.userId,chiefId:chief.userId},'LOCAL'),/NOT_FOUND/);
  await prepareRoundStaff(db,manager,'new-round',{judgeId:judge.userId,chiefId:chief.userId},'LOCAL');
  const links=await db.query<{id:string;role_code:string}>(stmt("SELECT t.id,r.role_code FROM scoped_task t JOIN round_task_link l ON l.task_id=t.id JOIN role_assignment r ON r.task_id=t.id WHERE l.round_id='new-round'"));const drawTask=links.find(x=>x.role_code==='ROBOTICS_JUDGE')!.id;
  await assert.rejects(drawForTask(db,chief,drawTask,'LOCAL'),/NOT_FOUND/);
  await drawForTask(db,judge,drawTask,'LOCAL');
  await assert.rejects(drawForTask(db,judge,drawTask,'LOCAL'),/DRAW_REVIEW/);
  const ready=await staffingDetails(db,chief,'new-round');assert.equal(ready.canAssign,true);
  const body={revision:ready.revision!,mode:'DUAL' as const,judgeA:judge.userId,judgeB:judgeb.userId,camera:camera.userId};
  await assert.rejects(assignProductStaff(db,manager,'new-round',body,'LOCAL'),/NOT_FOUND/);
  await assignProductStaff(db,chief,'new-round',body,'LOCAL');
  const staffed=await staffingDetails(db,manager,'new-round');assert.equal(staffed.staff.length,3);assert.equal(staffed.mode,'DUAL');
  assert.equal((await db.query(stmt("SELECT * FROM round_timing_event"))).length,0);
 }finally{db.close()}
});
