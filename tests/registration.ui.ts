import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {serve} from '@hono/node-server';
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
import {randomHex} from '../src/core/auth/crypto.ts';
import {createDemoRuntime,demoForm1Headers,demoForm2Headers} from '../src/local/demo.ts';
import {createApp} from '../src/core/app.ts';
test('browser synthetic Form 1 preview/commit and Form 2 stage in real admin screen',async()=>{
 const password=randomHex(16),runtime=await createDemoRuntime(password),origin='http://127.0.0.1:15174',dir=await mkdtemp(join(tmpdir(),'sncms-ui-'));
 const app=createApp({mode:'local',version:'test',auth:{service:runtime.authService,origin,secureCookies:false},registration:runtime.registration});
 const api=serve({fetch:app.fetch,hostname:'127.0.0.1',port:18788});
 const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:15174,strictPort:true,proxy:{'/api':'http://127.0.0.1:18788'}}});
 let browser;
 try{
  const f1=join(dir,'form1.json'),f2=join(dir,'form2.json');
  await writeFile(f1,JSON.stringify({headers:demoForm1Headers,rows:[{values:['test','Synthetic Team','Schools','Demo school','3','TEST CONTACT','0900000000','coach','yes','yes','test@example.invalid'],responseId:'one'}]}));
  const a=Array<string>(64).fill('');a[0]='test';a[1]='Synthetic Team';a[3]='Schools';a[4]='0900000000';a[5]='3';a[6]='TEST SUPERVISOR';a[7]='0900000001';a[8]='coach';a[9]='yes';a[62]='test@example.invalid';a[63]='synthetic-private-ref';
  for(let i=0;i<3;i++){const j=10+i*4;a[j]='TEST STUDENT '+i;a[j+1]='2010-01-01';a[j+2]='Demo school';a[j+3]='8'}
  await writeFile(f2,JSON.stringify({headers:demoForm2Headers,rows:[{values:a,responseId:'two'}]}));
  await vite.listen();browser=await puppeteer.launch({args:chromium.args.filter(arg=>arg!=='--disable-web-security'&&arg!=='--disable-site-isolation-trials'),executablePath:await chromium.executablePath(),headless:true});
  const page=await browser.newPage();await page.setViewport({width:1440,height:900});await page.goto(origin+'/admin',{waitUntil:'domcontentloaded'});await page.waitForSelector('#login');
  await page.type('#login','demo.registrar');await page.type('#password',password);await page.click('.login button');await page.waitForSelector('#reg-season');
  await page.type('#reg-season','demo-season');await page.type('#reg-epoch','demo-epoch');
  const upload=async(file:string)=>{const input=await page.$('input#snapshot');assert.ok(input);await input.uploadFile(file);await page.waitForFunction(()=>!document.querySelector<HTMLButtonElement>('.import-area button.primary')?.disabled);await page.click('.import-area button.primary');await page.waitForSelector('.preview');assert.match(await page.$eval('.metrics',e=>e.textContent??''),/1مرشحة/);await page.click('.preview button');await page.waitForFunction(()=>document.querySelector('.import-area')?.textContent?.includes('اكتمل الاستيراد التجريبي'));};
  await upload(f1);await page.waitForSelector('.team-list li');assert.match(await page.$eval('.team-list',e=>e.textContent??''),/Synthetic Team/);
  await page.select('#source','FORM2');await upload(f2);await page.waitForFunction(()=>document.querySelector('.team-grid')?.textContent?.includes('مقدم'));
  const text=await page.$eval('.registration-panel',el=>el.textContent??'');assert.doesNotMatch(text,/TEST CONTACT|TEST STUDENT|TEST SUPERVISOR|0900000000|test@example.invalid|synthetic-private-ref/);
  await page.setViewport({width:390,height:850});await page.evaluate(()=>scrollTo(0,0));assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 }finally{await browser?.close();await vite.close();api.close();runtime.db.close();await rm(dir,{recursive:true,force:true})}
});
