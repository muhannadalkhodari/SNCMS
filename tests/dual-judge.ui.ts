import assert from 'node:assert/strict';import {test} from 'node:test';import {createServer} from 'vite';import {serve} from '@hono/node-server';
import puppeteer,{type Page} from 'puppeteer-core';import chromium from '@sparticuz/chromium';
import {randomHex} from '../src/core/auth/crypto.ts';import {createApp} from '../src/core/app.ts';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';import {readEffectiveRoundScore} from '../src/core/robotics/approval.ts';
test('two phones independently submit, conflict, outside review, correction and chief approval',async()=>{
 const password=randomHex(16),db=new SqliteDatabase(':memory:');await migrate(db);const f=await seedSyntheticRound(db,password,'DUAL'),origin='http://127.0.0.1:15177';
 const app=createApp({mode:'local',version:'test',auth:{service:f.service,origin,secureCookies:false},robotics:{db,authority:'LOCAL',syntheticOnly:true}});
 const api=serve({fetch:app.fetch,hostname:'127.0.0.1',port:18791});const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:15177,strictPort:true,proxy:{'/api':'http://127.0.0.1:18791'}}});let browser;
 try{await vite.listen();browser=await puppeteer.launch({args:chromium.args.filter(arg=>arg!=='--disable-web-security'&&arg!=='--disable-site-isolation-trials'),executablePath:await chromium.executablePath(),headless:true});
 const open=async(login:string,task:string,width:number)=>{const context=await browser!.createBrowserContext(),page=await context.newPage();await page.setViewport({width,height:850});await page.goto(origin+'/judge',{waitUntil:'domcontentloaded'});await page.waitForSelector('#login');await page.type('#login',login);await page.type('#password',password);await page.click('.login button');await page.waitForSelector('#season');await page.type('#season','demo-robotics');await page.click('.search button');await page.waitForSelector('.tasks button');await page.evaluate((id:string)=>Array.from(document.querySelectorAll('.tasks li')).find(e=>e.textContent?.includes(id))?.querySelector('button')?.click(),task);await page.waitForSelector('.judge-card fieldset');return page};
 const a=await open('demo.judge',f.staff.judgeTaskIds[0]!,360),b=await open('demo.judgeb',f.staff.judgeTaskIds[1]!,430);
 assert.equal(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.equal(await b.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await a.click('.submit-card');await a.waitForFunction(()=>document.querySelector('.judge-match')?.textContent?.includes('بانتظار'));
 await b.evaluate(()=>{const field=[...document.querySelectorAll('.judge-card fieldset')].find(x=>x.querySelector('legend')?.textContent?.includes('الحيوانات عند'));[...field!.querySelectorAll('button')].find(x=>x.textContent?.includes('مجموعة حيوانات'))?.click()});
 await b.evaluate(()=>{const field=[...document.querySelectorAll('.judge-card fieldset')].find(x=>x.querySelector('legend')?.textContent?.includes('الحيوانات عند'))!;const row=field.querySelector('.judge-row')!;const selects=row.querySelectorAll('select');selects[1]!.value='OUTSIDE';selects[1]!.dispatchEvent(new Event('change',{bubbles:true}));selects[2]!.value='ZERO';selects[2]!.dispatchEvent(new Event('change',{bubbles:true}))});
 await b.click('.submit-card');await b.waitForFunction(()=>document.querySelector('.judge-match')?.textContent?.includes('اختلاف'));
 assert.equal(await readEffectiveRoundScore(db,f.draw.attemptId),null);
 const c=await open('demo.chief','demo-chief-task',390);
 await c.waitForFunction(()=>document.querySelector('.judge-card')?.textContent?.includes('تعارض في المشترك'));
 const blocked=await c.evaluate(()=>[...document.querySelectorAll<HTMLButtonElement>('.judge-card button')].find(x=>x.textContent?.includes('اعتماد النتيجة'))?.disabled);assert.equal(blocked,true);
 await c.type('.judge-card fieldset input[dir=ltr]','DEMO-VIDEO-REVIEW');await c.click('.judge-card fieldset input[type=checkbox]');await c.click('.judge-card fieldset button');await c.waitForFunction(()=>document.querySelector('.judge-card')?.textContent?.includes('تصحيح مفتوح'));
 await b.evaluate(()=>{const field=[...document.querySelectorAll('.judge-card fieldset')].find(x=>x.querySelector('legend')?.textContent?.includes('الحيوانات عند'))!;field.querySelector<HTMLButtonElement>('.judge-row button')?.click()});
 await b.click('.submit-card');await b.waitForFunction(()=>document.querySelector('.judge-match')?.textContent?.includes('تطابقت الوقائع'));
 await c.evaluate(()=>[...document.querySelectorAll<HTMLButtonElement>('.judge-card button')].find(x=>x.textContent?.includes('تحديث المطابقة'))?.click());
 await c.waitForFunction(()=>[...document.querySelectorAll<HTMLButtonElement>('.judge-card button')].find(x=>x.textContent?.includes('اعتماد النتيجة'))?.disabled===false);
 await c.evaluate(()=>[...document.querySelectorAll<HTMLButtonElement>('.judge-card button')].find(x=>x.textContent?.includes('اعتماد النتيجة'))?.click());
 await c.waitForFunction(()=>document.querySelector('.judge-card')?.textContent?.includes('تم الاعتماد الداخلي'));
 assert.deepEqual((await readEffectiveRoundScore(db,f.draw.attemptId))?.map(x=>x.score),[0,0]);
 }finally{await browser?.close();await vite.close();api.close();db.close()}
});
