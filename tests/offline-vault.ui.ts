import {AuthService} from '../src/core/auth/service.ts';import {writeOwnCard,type CardCommand} from '../src/core/robotics/cards.ts';
import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {execFileSync} from 'node:child_process';import {createHash,createPublicKey} from 'node:crypto';import {createServer} from 'node:net';import {once} from 'node:events';
import {startOffline} from '../src/local/offline.ts';import {randomHex} from '../src/core/auth/crypto.ts';import puppeteer from 'puppeteer-core';import chromium from '@sparticuz/chromium';
test('trusted local HTTPS: encrypted judge task survives offline reload and is never approved locally',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sncms-vault-ui-')),cert=join(root,'cert.pem'),key=join(root,'key.pem'),pw=randomHex(16),pass='local synthetic vault phrase';let browser;let runtime:Awaited<ReturnType<typeof startOffline>>|undefined;
 try{
  execFileSync(process.execPath,['scripts/package-offline.mjs'],{stdio:'ignore'});execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',key,'-out',cert,'-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
  const spki=createPublicKey(execFileSync('openssl',['x509','-in',cert,'-pubkey','-noout'])).export({type:'spki',format:'der'}),pin=createHash('sha256').update(spki).digest('base64');
  const sock=createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');const addr=sock.address();if(!addr||typeof addr==='string')throw Error();const origin='https://127.0.0.1:'+addr.port;await new Promise<void>(r=>sock.close(()=>r()));
  runtime=await startOffline({root:resolve('dist/offline'),dataDir:join(root,'data'),origin,bind:'127.0.0.1',certPath:cert,keyPath:key,initialDemoPassword:pw,syntheticOnly:true});
  browser=await puppeteer.launch({args:[...chromium.args.filter(a=>a!=='--disable-web-security'&&a!=='--disable-site-isolation-trials'&&a!=='--ignore-certificate-errors'), '--ignore-certificate-errors-spki-list='+pin],executablePath:await chromium.executablePath(),headless:true});const page=await browser.newPage();await page.setViewport({width:390,height:850});await page.goto(origin+'/judge',{waitUntil:'domcontentloaded'});
  await page.waitForSelector('#login');await page.waitForFunction(()=>isSecureContext&&!!navigator.serviceWorker.controller,{timeout:15000});
  await page.type('#login','demo.judge');await page.type('#password',pw);await page.click('.login button');await page.waitForSelector('#season');await page.type('#season','demo-robotics');await page.click('.search button');await page.waitForSelector('.tasks button');
  const task=(await runtime.db.query<{task_id:string}>({sql:'SELECT task_id FROM round_judge_assignment WHERE role=?',args:['SINGLE']}))[0]!.task_id;
  await page.evaluate(id=>{const row=Array.from(document.querySelectorAll('.tasks li')).find(e=>e.textContent?.includes(id));row?.querySelector('button')?.click()},task);
  await page.waitForSelector('.offline-box input');await page.type('.offline-box input',pass);await page.click('.offline-box button');await page.waitForSelector('.offline-actions button');await page.click('.offline-actions button');await page.waitForFunction(()=>document.querySelector('.offline-box .notice')?.textContent?.includes('محفوظ مشفراً'));
  const stored=await page.evaluate(async()=>{const db=await new Promise<IDBDatabase>((r,j)=>{const q=indexedDB.open('sncms-offline-v1');q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error)});const rows=await new Promise<unknown[]>((r,j)=>{const q=db.transaction('vault').objectStore('vault').getAll();q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error)});db.close();return JSON.stringify(rows)});
  assert.ok(stored.length>300);assert.ok(!stored.includes(task));assert.doesNotMatch(stored,/password|demo\.judge|allowedSlots|firstAnimalReleaseMs/);
  await page.setOfflineMode(true);await page.goto(origin+'/offline',{waitUntil:'domcontentloaded'});await page.waitForSelector('input[type=password]');await page.type('input[type=password]',pass);await page.click('button.primary');await page.waitForFunction(id=>Array.from(document.querySelectorAll('li button')).some(b=>b.textContent?.includes(id)),{},task);
  await page.click('li button');await page.waitForSelector('.judge-card');await page.click('.judge-card .save-card');await page.waitForFunction(()=>document.querySelector('.judge-card')?.textContent?.includes('لم يصل للخادم'));assert.equal((await runtime.db.query({sql:'SELECT id FROM judge_card_rev'})).length,0);
  await page.click('.judge-card .page-head button');await page.waitForSelector('li button');await page.setOfflineMode(false);
  const auth=await new AuthService(runtime.db).login('demo.judge',pw);if(auth.kind!=='ok')throw Error();
  await page.setRequestInterception(true);let dropped=false;const onRequest=async(req:import('puppeteer-core').HTTPRequest)=>{if(!dropped&&req.url().endsWith('/card/revisions')&&req.method()==='POST'){dropped=true;const command=JSON.parse(req.postData()!) as CardCommand;await writeOwnCard(runtime!.db,auth.principal,command,'LOCAL');await req.abort();}else await req.continue();};
  page.on('request',onRequest);await page.click('button.primary');await page.waitForFunction(()=>Array.from(document.querySelectorAll('p[role=status]')).some(p=>p.textContent?.includes('معلق 1')));
  assert.equal((await runtime.db.query({sql:'SELECT id FROM judge_card_rev'})).length,1);assert.equal(dropped,true);
  page.off('request',onRequest);await page.setRequestInterception(false);await page.click('button.primary');await page.waitForFunction(()=>Array.from(document.querySelectorAll('p[role=status]')).some(p=>p.textContent?.includes('وصل 1')));
  assert.equal((await runtime.db.query({sql:'SELECT id FROM judge_card_rev'})).length,1);
  assert.equal((await runtime.db.query({sql:'SELECT id FROM round_approval'})).length,0);

 }finally{await browser?.close();await runtime?.close();await rm(root,{recursive:true,force:true})}
});
