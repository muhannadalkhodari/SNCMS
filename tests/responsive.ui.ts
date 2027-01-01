import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { serve } from '@hono/node-server';
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
import { SqliteDatabase } from '../src/local/db/sqlite.ts';
import { migrate } from '../src/core/db/migrations.ts';
import { provisionUser, AuthService } from '../src/core/auth/service.ts';
import { randomHex } from '../src/core/auth/crypto.ts';
import { createApp } from '../src/core/app.ts';
import { stmt } from '../src/core/db/port.ts';

test('mobile field/admin RTL shell, accessible touch controls, offline assets and authenticated own tasks',async()=>{
  const db=new SqliteDatabase(':memory:');const at=new Date().toISOString(),password=randomHex(16);
  const origin='http://127.0.0.1:15173';
  await migrate(db,at);const user=await provisionUser(db,'layout.test',password);
  await db.batch([
    stmt('INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES(?,?,?,?,?,?)','test','test','Synthetic','DRAFT','UTC',at),
    stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','cat','test','SCHOOL','Demo',3,6,200,'t','t',at),
    stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)','task-only','test','cat','ROBOTICS','ACTIVE',user,at),
    stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)','grant',user,'ROBOTICS_JUDGE','test','cat','task-only','ACTIVE',at,user)
  ]);
  const app=createApp({mode:'local',version:'test',auth:{service:new AuthService(db),origin,secureCookies:false}});
  const api=serve({fetch:app.fetch,hostname:'127.0.0.1',port:18787});
  const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:15173,strictPort:true,proxy:{'/api':'http://127.0.0.1:18787'}}});
  let browser;
  try{
    await vite.listen();
    browser=await puppeteer.launch({args:chromium.args.filter(arg=>arg!=='--disable-web-security'&&arg!=='--disable-site-isolation-trials'),executablePath:await chromium.executablePath(),headless:true});
    const page=await browser.newPage();const external:string[]=[];
    page.on('request',req=>{if(!req.url().startsWith(origin)&&!req.url().startsWith('data:'))external.push(req.url())});
    const layouts=[];
    for(const path of ['/judge','/admin'])for(const width of [360,390,430,768,1440]){
      await page.setViewport({width,height:900});
      await page.goto(origin+path,{waitUntil:'domcontentloaded'});
      await page.waitForSelector('#login');
      await page.evaluate(async()=>{await document.fonts.ready});
      const metrics=await page.evaluate(()=>({rtl:document.documentElement.dir,width:document.documentElement.scrollWidth,viewport:innerWidth,minTouch:Math.min(...Array.from(document.querySelectorAll('a:not(.skip),button,input'),el=>el.getBoundingClientRect().height)),headline:!!document.querySelector('h1'),font:document.fonts.check('400 16px "Noto Sans Arabic"')}));
      assert.equal(metrics.rtl,'rtl');assert.ok(metrics.width<=metrics.viewport,JSON.stringify(metrics));assert.ok(metrics.minTouch>=48,JSON.stringify(metrics));assert.ok(metrics.headline&&metrics.font);
      layouts.push({path,width,minTouch:metrics.minTouch});
      if(process.env.SNCMS_UI_SCREENSHOT_DIR&&((path==='/judge'&&width===390)||(path==='/admin'&&width===1440)))await page.screenshot({path:process.env.SNCMS_UI_SCREENSHOT_DIR+path+'.png',fullPage:false});
    }
    await page.setViewport({width:390,height:850});await page.goto(origin+'/judge',{waitUntil:'domcontentloaded'});await page.waitForSelector('#login');
    await page.focus('#login');await page.keyboard.type('layout.test');await page.focus('#password');await page.keyboard.type(password);
    await page.click('button[type=submit]');
    await page.waitForSelector('#season',{timeout:8000});await page.type('#season','test');await page.click('button[type=submit]');
    await page.waitForSelector('.tasks li');assert.match(await page.$eval('.tasks',el=>el.textContent??''),/task-only/);
    await page.click('.page-head button');await page.waitForSelector('#login');
    assert.deepEqual(external,[]);
    console.log(JSON.stringify(layouts));
  }finally{await browser?.close();await vite.close();api.close();db.close()}
});
