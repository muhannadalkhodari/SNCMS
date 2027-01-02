import {test} from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'vite';import {serve} from '@hono/node-server';import puppeteer,{type Page} from 'puppeteer-core';import chromium from '@sparticuz/chromium';
import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {stmt} from '../src/core/db/port.ts';import {transitionRound} from '../src/core/robotics/timing.ts';import {displayProjection} from '../src/core/robotics/display.ts';import {createApp} from '../src/core/app.ts';import {writeOwnCard,readOwnCard} from '../src/core/robotics/cards.ts';import {refreshReconciliation} from '../src/core/robotics/reconciliation.ts';import {approveRound} from '../src/core/robotics/approval.ts';
test('Chromium signed-out arena A/B and one-hour board: manual-only start, isolation, reload same timer, result window and logo',async()=>{
 const db=new SqliteDatabase(':memory:');await migrate(db);const f=await seedSyntheticRound(db,randomHex(16),'SINGLE','PLANNED'),origin='http://127.0.0.1:15188',base=new Date();const at=(ms:number)=>new Date(base.getTime()+ms);let time=at(0);
 await db.batch([stmt("UPDATE season SET status='ACTIVE' WHERE id=?",f.season),stmt("UPDATE venue_resource SET label='الحلبة 1' WHERE id='demo-field'"),stmt('UPDATE schedule_slot SET starts_at=?,ends_at=? WHERE id=?',at(-900000).toISOString(),at(-700000).toISOString(),'demo-slot'),
 stmt('INSERT INTO venue_resource(id,season_id,type,label,capacity,active) VALUES(?,?,?,?,?,?)','field-b',f.season,'FIELD','الحلبة 2',1,1),
 stmt('INSERT INTO schedule_slot(id,season_id,resource_id,proposal_id,starts_at,ends_at,state) VALUES(?,?,?,?,?,?,?)','slot-b',f.season,'field-b','demo-sp',at(-400000).toISOString(),at(-200000).toISOString(),'ACTIVE'),
 stmt('INSERT INTO round(id,season_id,category_id,schedule_slot_id,kind,ordinal,state) VALUES(?,?,?,?,?,?,?)','round-b',f.season,f.category,'slot-b','NORMAL',2,'PLANNED'),
 ...[['demo-robo-c','C','A'],['demo-robo-d','D','B']].flatMap(([id,name,side])=>[stmt('INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)',id!,f.season,f.category,id!,'Synthetic '+name,id!,3,'ACCEPTED',base.toISOString()),stmt('INSERT INTO round_slot(id,season_id,category_id,round_id,slot,team_id,count_in_ranking) VALUES(?,?,?,?,?,?,?)','slot-b-'+side,f.season,f.category,'round-b',side!,id!,1)])]);
 const app=createApp({mode:'local',version:'test',auth:{service:f.service,origin,secureCookies:false},robotics:{db,authority:'LOCAL',syntheticOnly:true}});
 // The real public projection is queried from the real database with an explicit test clock.
 // Only the elapsed time is accelerated, not any round state, score or response body.
 const api=serve({fetch:async req=>new URL(req.url).pathname==='/api/v1/robotics/public/displays'?new Response(JSON.stringify(await displayProjection(db,time)),{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}}):app.fetch(req),hostname:'127.0.0.1',port:18802});
 const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:15188,strictPort:true,proxy:{'/api':'http://127.0.0.1:18802'}}});let browser;
 const task=f.staff.judgeTaskIds[0]!,attempt=f.draw.attemptId;
 try{await vite.listen();browser=await puppeteer.launch({args:chromium.args.filter(a=>a!=='--disable-web-security'&&a!=='--disable-site-isolation-trials'),executablePath:await chromium.executablePath(),headless:true});
 const open=async(path:string)=>{const ctx=await browser!.createBrowserContext(),p=await ctx.newPage();await p.setViewport({width:1440,height:900});await p.goto(origin+path);await p.waitForSelector('.live-display');return p};
 const a=await open('/display/arena?hall=1'),b=await open('/display/arena?hall=2'),board=await open('/display/schedule');
 const has=async(p:Page,text:string)=>p.waitForFunction(x=>document.body.innerText.includes(x),{},text);
 const timer=async(p:Page,lower:number,upper:number)=>p.waitForFunction((l,u)=>{const text=document.querySelector('.display-countdown')?.textContent;if(!text||!/^\d\d:\d\d$/.test(text))return false;const [m,s]=text.split(':').map(Number);const n=m!*60+s!;return n>=l&&n<=u},{},lower,upper);
 await has(a,'الجولة التالية');await has(b,'الجولة التالية');assert.equal(await a.$('.display-countdown'),null);assert.equal(await b.$('.display-countdown'),null);await has(board,'الجولات الحالية والقادمة خلال ساعة');
 // Actual authorized judge action only. B remains unstarted.
 await transitionRound(db,f.j.principal,task,attempt,'START','LOCAL',base);await has(a,'الجولة الحالية');await timer(a,147,150);await has(b,'الجولة التالية');assert.equal(await b.$('.display-countdown'),null);await board.waitForSelector('tr.LIVE');
 time=at(40000);await a.reload();await timer(a,106,110);assert.equal(await b.$('.display-countdown'),null);
 time=at(150000);await transitionRound(db,f.j.principal,task,attempt,'END','LOCAL',time);await has(a,'بانتظار الاعتماد');
 const ctx=await readOwnCard(db,f.j.principal,task),payload={shared:{cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null},teams:ctx.allowedSlots.map(slot=>({slot,return:'NONE',leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]}))};
 await writeOwnCard(db,f.j.principal,{taskId:task,attemptId:attempt,drawId:ctx.drawId,ruleVersionId:ctx.ruleVersionId,epochId:ctx.epochId,expectedRevision:0,commandUuid:crypto.randomUUID(),state:'SUBMITTED',payload},'LOCAL',at(151000));
 const matched=await refreshReconciliation(db,f.c.principal,'demo-chief-task',attempt,'LOCAL',at(151500));assert.equal(matched.status,'MATCHED');
 await approveRound(db,f.c.principal,'demo-chief-task',attempt,{matchId:matched.matchId!,matchRevision:matched.revision!,inputDigest:matched.inputDigest,expectedApprovalRevision:0,reasonCode:'TEST_REVIEW',announce:true},'LOCAL',at(152000));
 time=at(152001);await has(a,'نتيجة الجولة');await board.waitForSelector('tr.RESULT');await has(b,'الجولة التالية');
 time=at(242000);await a.reload();await a.waitForFunction(()=>/نتيجة معتمدة · 01:(2[5-9]|30)/.test(document.querySelector('.display-next')?.textContent??''));await has(b,'الجولة التالية');
 time=at(332000);await a.waitForSelector('.closing-logo');await has(a,'انتهت الجولات');assert.equal(await a.$('.display-countdown'),null);await has(b,'الجولة التالية');assert.equal((await db.query(stmt('SELECT * FROM round_timing_event'))).length,2);
 }finally{await browser?.close();await vite.close();api.close();db.close()}
});
