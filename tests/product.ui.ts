import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {serve} from '@hono/node-server';
import puppeteer,{type Page} from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
import {randomHex} from '../src/core/auth/crypto.ts';
import {createApp} from '../src/core/app.ts';
import {createDemoRuntime} from '../src/local/demo.ts';
import {seedProductDemo} from '../src/local/product-demo.ts';
import {stmt} from '../src/core/db/port.ts';

test('approved product journey: manager, 24 teams and 48 rounds, separate judges, anonymous hall displays, manual start',async()=>{
 const password=randomHex(16),demo=await createDemoRuntime(password),db=demo.db,origin='http://127.0.0.1:15181';
 await seedProductDemo(db,password,new Date(),demo.registration.keys);
 const app=createApp({mode:'local',version:'test',auth:{service:demo.authService,origin,secureCookies:false},registration:demo.registration,robotics:{db,authority:'LOCAL',syntheticOnly:true,requireReadiness:true},evaluation:{db,authority:'LOCAL',syntheticOnly:true},product:{db,authority:'LOCAL',syntheticOnly:true,registrationKeys:demo.registration.keys}});
 const temp=await mkdtemp(join(tmpdir(),'sncms-private-ui-'));const pdf=join(temp,'fixture.pdf');await writeFile(pdf,'%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
 const api=serve({fetch:app.fetch,hostname:'127.0.0.1',port:18795});const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:15181,strictPort:true,proxy:{'/api':'http://127.0.0.1:18795'}}});let browser;
 try{
  await vite.listen();
  browser=await puppeteer.launch({args:chromium.args.filter(a=>a!=='--disable-web-security'&&a!=='--disable-site-isolation-trials'),executablePath:await chromium.executablePath(),headless:true});
  const open=async(path:string,width=1440)=>{const ctx=await browser!.createBrowserContext(),page=await ctx.newPage();await page.setViewport({width,height:900});await page.goto(origin+path,{waitUntil:'domcontentloaded'});return page};
  const login=async(page:Page,user:string)=>{await page.waitForSelector('#login');await page.type('#login','demo.'+user);await page.type('#password',password);await page.click('form button');await page.waitForSelector('.product-main')};
  const manager=await open('/admin');await login(manager,'manager');
  await manager.goto(origin+'/admin#teams');await manager.waitForSelector('.product-table tbody tr');
  assert.equal(await manager.$$eval('.product-table tbody tr',(els:Element[])=>els.length),24);
  assert.equal(await manager.$('#reg-season'),null);assert.equal(await manager.$('#reg-epoch'),null);
  await manager.click('.product-table tbody tr button');await manager.waitForSelector('.product-detail');
  await manager.goto(origin+'/admin#schedule');await manager.waitForSelector('.product-table tbody tr');
  assert.equal(await manager.$$eval('.product-table tbody tr',(els:Element[])=>els.length),48);
  await manager.goto(origin+'/admin#accounts');await manager.waitForSelector('.product-table tbody tr');
  const hall1=await open('/display/arena?hall=1'),hall2=await open('/display/arena?hall=2'),board=await open('/display/schedule');
  for(const p of [hall1,hall2]){await p.waitForSelector('.display-round.NEXT');assert.equal(await p.$('#login'),null)}
  await board.waitForSelector('.display-board tbody tr');assert.equal(await board.$('#login'),null);
  const a=await hall1.$eval('.display-teams',(el:Element)=>el.textContent),b=await hall2.$eval('.display-teams',(el:Element)=>el.textContent);assert.notEqual(a,b);
  const judge=await open('/judge#ROBOTICS',390);await login(judge,'judge');await judge.waitForSelector('.product-task button');
  assert.equal(await judge.$('#season'),null);
  await judge.click('.product-task button');await judge.waitForSelector('.round-timer button');
  assert.match(await judge.$eval('.round-timer',(el:Element)=>el.textContent??''),/بدء الجولة/);
  await judge.click('.round-timer button');await hall1.waitForSelector('.display-round.LIVE');
  assert.equal(await hall2.$('.display-round.LIVE'),null);await board.waitForSelector('.display-row.LIVE');
  assert.equal((await db.query(stmt("SELECT * FROM round_timing_event WHERE kind='START'"))).length,1);
  await hall1.reload();await hall1.waitForSelector('.display-round.LIVE');assert.equal((await db.query(stmt("SELECT * FROM round_timing_event WHERE kind='START'"))).length,1);
  const reception=await open('/admin#checkin',390);await login(reception,'reception');await reception.waitForSelector('.product-table tbody tr button');await (await reception.$$('.product-table tbody tr button'))[1]!.click();await reception.waitForSelector('.product-task button');
  await reception.evaluate(()=>[...document.querySelectorAll<HTMLButtonElement>('.product-task button')].find(b=>b.textContent==='حاضر')?.click());
  await reception.waitForFunction(()=>Array.from(document.querySelectorAll('.product-task .pill')).some(x=>x.textContent==='حاضر'));
  const inspector=await open('/judge#INSPECTION',390);await login(inspector,'inspector');await inspector.waitForSelector('.product-task button');await (await inspector.$$('.product-task button'))[1]!.click();await inspector.waitForSelector('input[type=number]');
  for(const el of await inspector.$$('input[type=number]'))await el.type('299');
  for(const el of await inspector.$$('form select'))await el.select('yes');
  await inspector.click('form button');await inspector.waitForFunction(()=>document.querySelector('.notice')?.textContent?.includes('ناجح'));
  const delivery=await open('/admin#delivery',390);await login(delivery,'delivery');await delivery.waitForFunction(()=>[...document.querySelectorAll('select option')].some(x=>x.textContent?.includes('S01')));
  await delivery.evaluate(()=>{const sel=[...document.querySelectorAll('select')][0]!;sel.value=[...sel.options].find(o=>o.textContent?.includes('S01'))!.value;sel.dispatchEvent(new Event('change',{bubbles:true}))});
  await delivery.waitForSelector('.product-table tbody tr button');await delivery.evaluate(()=>[...document.querySelectorAll('tr')].find(r=>r.textContent?.includes('التقرير البحثي'))?.querySelector('button')?.click());await delivery.waitForSelector('input[type=file]');
  const upload=await delivery.$('input[type=file]');await upload!.uploadFile(pdf);
  await delivery.waitForFunction(()=>!!document.querySelector('.evidence-picker a[download]'));
  await delivery.evaluate(()=>{const check=document.querySelector<HTMLInputElement>('.product-detail input[type=checkbox]');check?.click();[...document.querySelectorAll<HTMLButtonElement>('.product-detail button')].find(b=>b.textContent==='تثبيت نسخة الاستلام')?.click()});
  await delivery.waitForFunction(()=>[...document.querySelectorAll('.notice')].some(n=>n.textContent?.includes('تم حفظ الإجراء')));
  assert.ok((await db.query(stmt("SELECT r.id FROM submission_rev r JOIN submission s ON s.id=r.submission_id JOIN private_product_evidence e ON e.file_id=r.file_id WHERE s.kind='RESEARCH_REPORT'"))).length);
  const research=await open('/judge#RESEARCH',390);await login(research,'research');await research.waitForSelector('.product-task');
  assert.equal(await research.$$eval('.product-task',(els:Element[])=>els.length),72);
  assert.equal(await research.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(await judge.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(process.env.SNCMS_UI_SCREENSHOT_DIR){await manager.screenshot({path:process.env.SNCMS_UI_SCREENSHOT_DIR+'/accounts.png'});await hall1.screenshot({path:process.env.SNCMS_UI_SCREENSHOT_DIR+'/arena.png'});await board.screenshot({path:process.env.SNCMS_UI_SCREENSHOT_DIR+'/board.png'})}
 }finally{await browser?.close();await vite.close();api.close();db.close();await rm(temp,{recursive:true,force:true})}
});
