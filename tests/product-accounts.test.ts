import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime} from '../src/local/demo.ts';import {seedProductDemo} from '../src/local/product-demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {createApp} from '../src/core/app.ts';import {permits} from '../src/core/access/policy.ts';import {stmt} from '../src/core/db/port.ts';
test('season manager creates scoped staff account; cross-origin, judge, admin escalation and wrong category rejected; revocation effective',async()=>{
 const password=randomHex(16),demo=await createDemoRuntime(password),db=demo.db,origin='http://127.0.0.1:5173';
 try{
  await seedProductDemo(db,password);const app=createApp({mode:'local',version:'test',auth:{service:demo.authService,origin,secureCookies:false},product:{db,authority:'LOCAL',syntheticOnly:true}});
  const manager=await demo.authService.login('demo.manager',password),judge=await demo.authService.login('demo.judge',password);assert.equal(manager.kind,'ok');assert.equal(judge.kind,'ok');if(manager.kind!=='ok'||judge.kind!=='ok')throw Error();
  const post=(path:string,body:unknown,token=manager.token,site=origin)=>app.request('/api/v1/product'+path,{method:'POST',headers:{Cookie:'sncms_dev_session='+token,Origin:site,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const newPassword=randomHex(16),body={login:'fixture.staff',name:'موظف اختبار',password:newPassword,kind:'STAFF',role:'FINANCE',categoryId:'demo-SCHOOL'};
  assert.equal((await post('/accounts',body,judge.token)).status,404);
  assert.equal((await post('/accounts',body,manager.token,'https://example.invalid')).status,403);
  assert.equal((await post('/accounts',{...body,role:'SEASON_ADMIN'})).status,409);
  assert.equal((await post('/accounts',{...body,categoryId:'invalid'})).status,409);
  const created=await post('/accounts',body);assert.equal(created.status,201);const u=await created.json() as {id:string};assert.ok(!JSON.stringify(u).includes(newPassword));
  const logged=await demo.authService.login(body.login,newPassword);assert.equal(logged.kind,'ok');if(logged.kind!=='ok')throw Error();
  assert.equal(await permits(db,logged.principal,'finance.review',{seasonId:'demo-season',categoryId:'demo-SCHOOL'}),true);
  assert.equal(await permits(db,logged.principal,'finance.review',{seasonId:'demo-season',categoryId:'demo-UNI'}),false);
  assert.equal((await post('/accounts/'+u.id+'/role',{action:'GRANT',role:'SYSTEM_ADMIN',categoryId:null})).status,409);
  assert.equal((await post('/accounts/'+u.id+'/role',{action:'REVOKE',role:'FINANCE',categoryId:'demo-SCHOOL'})).status,200);
  assert.equal(await permits(db,logged.principal,'finance.review',{seasonId:'demo-season',categoryId:'demo-SCHOOL'}),false);
  assert.equal((await post('/accounts/'+u.id+'/role',{action:'GRANT',role:'SCHEDULER',categoryId:'demo-UNI'})).status,200);
  assert.equal(await permits(db,logged.principal,'schedule.read',{seasonId:'demo-season',categoryId:'demo-UNI'}),true);
  assert.equal((await db.query(stmt("SELECT * FROM audit_event WHERE target_id=?",u.id))).length,3);
 }finally{db.close()}
});
