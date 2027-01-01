import assert from 'node:assert/strict';import {test} from 'node:test';import {createServer} from 'vite';import {serve} from '@hono/node-server';
import puppeteer from 'puppeteer-core';import chromium from '@sparticuz/chromium';
import {randomHex} from '../src/core/auth/crypto.ts';import {createApp} from '../src/core/app.ts';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';
test('single judge phone card saves and submits only with server ACK',async()=>{
 const password=randomHex(16),db=new SqliteDatabase(':memory:');await migrate(db);const f=await seedSyntheticRound(db,password),origin='http://127.0.0.1:15176';
 const app=createApp({mode:'local',version:'test',auth:{service:f.service,origin,secureCookies:false},robotics:{db,authority:'LOCAL',syntheticOnly:true}});
 const api=serve({fetch:app.fetch,hostname:'127.0.0.1',port:18790});
 const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:15176,strictPort:true,proxy:{'/api':'http://127.0.0.1:18790'}}});let browser;
 try{
  await vite.listen();browser=await puppeteer.launch({args:chromium.args.filter(arg=>arg!=='--disable-web-security'&&arg!=='--disable-site-isolation-trials'),executablePath:await chromium.executablePath(),headless:true});
  const page=await browser.newPage();await page.setViewport({width:390,height:850});await page.goto(origin+'/judge',{waitUntil:'domcontentloaded'});await page.waitForSelector('#login');
  await page.type('#login','demo.judge');await page.type('#password',password);await page.click('.login button');await page.waitForSelector('#season');await page.type('#season','demo-robotics');await page.click('.search button');await page.waitForSelector('.tasks button');
  await page.evaluate(id=>{const row=Array.from(document.querySelectorAll('.tasks li')).find(e=>e.textContent?.includes(id));row?.querySelector('button')?.click()},f.staff.judgeTaskIds[0]!);
  await page.waitForSelector('.judge-card .save-card');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.click('.judge-card .save-card');await page.waitForFunction(()=>document.querySelector('.judge-card .notice')?.textContent?.includes('إصدار 1'));
  await page.click('.judge-card .submit-card');await page.waitForFunction(()=>document.querySelector('.judge-card .notice')?.textContent?.includes('إصدار 2'));
  assert.match(await page.$eval('.judge-card .notice',e=>e.textContent??''),/ليس اعتماداً/);
 }finally{await browser?.close();await vite.close();api.close();db.close()}
});
