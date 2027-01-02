import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime} from '../src/local/demo.ts';import {createApp} from '../src/core/app.ts';import {stmt} from '../src/core/db/port.ts';import {provisionUser} from '../src/core/auth/service.ts';import {randomHex} from '../src/core/auth/crypto.ts';
test('product volunteer application, named account, atomic duplicate and shift checks, scoped task completion',async()=>{
 const pw=randomHex(16),d=await createDemoRuntime(pw),origin='http://127.0.0.1:5173';try{
 const manager=await provisionUser(d.db,'test.manager',pw),vol=await provisionUser(d.db,'test.volunteer',pw),other=await provisionUser(d.db,'test.outsider',pw),at=new Date().toISOString();
 await d.db.batch([stmt("UPDATE season SET status='ACTIVE' WHERE id='demo-season'"),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)','test-role',manager,'SEASON_ADMIN','demo-season','ACTIVE',at,manager),stmt('INSERT INTO staff_profile VALUES(?,?,?,?,?)','demo-season',vol,'متطوع تجريبي','VOLUNTEER',at)]);
 const app=createApp({mode:'local',version:'test',auth:{service:d.authService,origin,secureCookies:false},product:{db:d.db,authority:'LOCAL',syntheticOnly:true,registrationKeys:d.registration.keys}});
 const auth=async(login:string)=>{const r=await app.request('/api/v1/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({login,password:pw})});assert.equal(r.status,200);return r.headers.get('set-cookie')!.split(';')[0]!};
 const [m,v,o]=await Promise.all(['test.manager','test.volunteer','test.outsider'].map(auth));
 const post=(path:string,cookie:string,b:unknown)=>app.request('/api/v1/product'+path,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(b)});
 const get=(path:string,cookie:string)=>app.request('/api/v1/product'+path,{headers:{Cookie:cookie}});
 const ok=async(r:Response)=>{assert.equal(r.status,201,await r.clone().text());return await r.json() as {id:string;taskId:string;revision:number}};
 const input={name:'متطوع تجريبي',phone:'0900000000',skills:['تنظيم'],availability:'اليوم الأول'};
 assert.equal((await get('/volunteers',v!)).status,404);
 const a=await ok(await post('/volunteers/stage',m!,input)),b=await ok(await post('/volunteers/stage',m!,{...input,name:'متطوع آخر'}));
 const review={applicationId:a.id,expectedRevision:0,decision:'ACCEPTED',reasonCode:'COMMITTEE_REVIEW',userId:other};
 assert.equal((await post('/volunteers/review',m!,review)).status,409);
 await ok(await post('/volunteers/review',m!,{...review,userId:vol}));
 assert.equal((await post('/volunteers/review',m!,{...review,userId:vol,applicationId:b.id})).status,409);
 const cat=(await d.db.query<{id:string}>(stmt('SELECT id FROM category WHERE season_id=? ORDER BY code','demo-season')))[0]!.id;
 const shift=await ok(await post('/volunteers/shift',m!,{categoryId:cat,label:'الاستقبال',startsAt:'2027-03-28T09:00',endsAt:'2027-03-28T11:00'}));
 const s=await ok(await post('/volunteers/assign',m!,{applicationId:a.id,shiftId:shift.id,label:'استقبال الفرق'}));
 assert.equal((await get('/volunteer-task/'+s.taskId,o!)).status,404);
 assert.equal((await get('/volunteer-task/'+s.taskId,v!)).status,200);
 assert.equal((await post('/volunteer-task/'+s.taskId+'/event',v!,{kind:'COMPLETED',expectedRevision:0})).status,409);
 await ok(await post('/volunteer-task/'+s.taskId+'/event',v!,{kind:'CHECKED_IN',expectedRevision:0}));await ok(await post('/volunteer-task/'+s.taskId+'/event',v!,{kind:'COMPLETED',expectedRevision:1}));
 assert.equal((await post('/volunteers/assign',m!,{applicationId:a.id,shiftId:shift.id,label:'استقبال الفرق'})).status,409);
 assert.equal((await get('/volunteer-task/'+s.taskId,v!)).status,404);
 const desk=await (await get('/volunteers',m!)).text();assert.match(desk,/COMPLETED/);assert.doesNotMatch(desk,/0900000000/);
 }finally{d.db.close()}
});
