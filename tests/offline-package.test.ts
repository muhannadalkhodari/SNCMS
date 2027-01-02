import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,readFile,cp,rm,writeFile,readdir,stat} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {execFileSync,spawn,type ChildProcess} from 'node:child_process';import {request} from 'node:https';import {createServer} from 'node:net';import {once} from 'node:events';import {randomBytes} from 'node:crypto';
import {randomHex} from '../src/core/auth/crypto.ts';
async function freePort(){const srv=createServer();srv.listen(0,'127.0.0.1');await once(srv,'listening');const address=srv.address();if(!address||typeof address==='string')throw Error();const port=address.port;await new Promise<void>(r=>srv.close(()=>r()));return port}
function https(origin:string,path:string,ca:Buffer|undefined,opts:{method?:string;body?:unknown;cookie?:string;host?:string}={}){
 return new Promise<{status:number;data:Buffer;headers:import('node:http').IncomingHttpHeaders}>((resolve,reject)=>{
 const data=opts.body===undefined?undefined:JSON.stringify(opts.body),headers:Record<string,string>={Origin:origin,...(opts.host?{Host:opts.host}:{}),...(opts.cookie?{Cookie:opts.cookie}:{}),...(data?{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(data))}:{})};
 const req=request(origin+path,{method:opts.method??'GET',ca,headers,timeout:5000},res=>{const b:Buffer[]=[];res.on('data',v=>b.push(v));res.on('end',()=>resolve({status:res.statusCode!,data:Buffer.concat(b),headers:res.headers}))});req.on('timeout',()=>req.destroy(Error('timeout')));req.on('error',reject);req.end(data);
 });
}
function ready(child:ChildProcess){return new Promise<void>((resolve,reject)=>{let buffer='';const timer=setTimeout(()=>reject(Error('offline start timeout: '+buffer)),30000);child.stdout?.on('data',b=>{buffer+=String(b);if(buffer.includes('server ready')){clearTimeout(timer);resolve()}});child.stderr?.on('data',b=>buffer+=String(b));child.once('exit',code=>{clearTimeout(timer);reject(Error('offline exited '+code+': '+buffer))})})}
const stop=async(c:ChildProcess|undefined)=>{if(!c||c.exitCode!==null)return;c.kill('SIGTERM');await once(c,'exit')};
test('standalone bundle starts outside node_modules, trusted HTTPS, local assets and durable SQLite',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sncms-offline-'));let child:ChildProcess|undefined;
 try{
  execFileSync(process.execPath,['node_modules/vite/bin/vite.js','build'],{cwd:process.cwd(),stdio:'ignore'});execFileSync(process.execPath,['scripts/package-offline.mjs'],{cwd:process.cwd(),stdio:'ignore'});await cp(resolve('dist/offline'),join(root,'package'),{recursive:true});
  const cert=join(root,'test-cert.pem'),key=join(root,'test-key.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',key,'-out',cert,'-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-addext','extendedKeyUsage=serverAuth'],{stdio:'ignore'});
  const ca=await readFile(cert),origin='https://127.0.0.1:'+await freePort(),pw=randomHex(16),env={...process.env,SNCMS_OFFLINE_SYNTHETIC:'1',SNCMS_ORIGIN:origin,SNCMS_BIND:'127.0.0.1',SNCMS_DATA_DIR:join(root,'data'),SNCMS_TLS_CERT:cert,SNCMS_TLS_KEY:key,SNCMS_DEMO_PASSWORD:pw,HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1'};
  const boot=()=>spawn(process.execPath,['server.mjs'],{cwd:join(root,'package'),env,stdio:['ignore','pipe','pipe']});
  child=boot();await ready(child);
  await assert.rejects(https(origin,'/api/v1/health',undefined),/self-signed|certificate/i);
  assert.equal((await https(origin,'/api/v1/health',ca)).status,200);
  const view=await https(origin,'/judge',ca);assert.equal(view.status,200);assert.match(view.headers['content-security-policy'] as string,/connect-src 'self'/);
  const assets=JSON.parse(await readFile(join(root,'package','manifest.json'),'utf8')) as {files:Record<string,string>};
  for(const path of Object.keys(assets.files)){const asset=await https(origin,'/'+path,ca);assert.equal(asset.status,200);assert.ok(asset.data.length);}
  await assert.rejects(https(origin,'/admin',ca,{host:'unexpected.test'}),/Hostname/);
  assert.equal((await https(origin,'/manifest.json',ca)).status,404);
  const auth=await https(origin,'/api/v1/auth/login',ca,{method:'POST',body:{login:'demo.judge',password:pw}});assert.equal(auth.status,200);assert.match(auth.headers['set-cookie']?.join(';')??'',/Secure/i);assert.match(auth.headers['set-cookie']?.join(';')??'',/HttpOnly/i);
  await stop(child);child=boot();await ready(child);
  assert.equal((await https(origin,'/api/v1/auth/login',ca,{method:'POST',body:{login:'demo.judge',password:pw}})).status,200);
  await stop(child);child=undefined;
  const asset=Object.keys(assets.files).find(n=>n.endsWith('.js'))!;await writeFile(join(root,'package','web',asset),'tampered');
  child=boot();await assert.rejects(ready(child),/ASSET_INTEGRITY/);child=undefined;
 }finally{await stop(child);await rm(root,{recursive:true,force:true})}
});

test('standalone product package persists synthetic active season, encrypted roster and manual timer through restart',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sncms-product-offline-'));let child:ChildProcess|undefined;
 try{
  execFileSync(process.execPath,['node_modules/vite/bin/vite.js','build'],{cwd:process.cwd(),stdio:'ignore'});execFileSync(process.execPath,['scripts/package-offline.mjs'],{cwd:process.cwd(),stdio:'ignore'});await cp(resolve('dist/offline'),join(root,'package'),{recursive:true});
  const cert=join(root,'test-cert.pem'),key=join(root,'test-key.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',key,'-out',cert,'-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-addext','extendedKeyUsage=serverAuth'],{stdio:'ignore'});
  const backupKey=join(root,'backup.key');await writeFile(backupKey,randomBytes(32),{mode:0o600});const backupDir=join(root,'backups');
  const ca=await readFile(cert),origin='https://127.0.0.1:'+await freePort(),pw=randomHex(16),env={...process.env,SNCMS_BACKUP_DIR:backupDir,SNCMS_BACKUP_KEY_FILE:backupKey,SNCMS_OFFLINE_SYNTHETIC:'1',SNCMS_OFFLINE_PRODUCT:'1',SNCMS_ORIGIN:origin,SNCMS_BIND:'127.0.0.1',SNCMS_DATA_DIR:join(root,'data'),SNCMS_TLS_CERT:cert,SNCMS_TLS_KEY:key,SNCMS_DEMO_PASSWORD:pw,HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1'};
  const boot=()=>spawn(process.execPath,['server.mjs'],{cwd:join(root,'package'),env,stdio:['ignore','pipe','pipe']});
  const parse=(r:{data:Buffer})=>JSON.parse(r.data.toString());
  const login=async(login:string)=>{const r=await https(origin,'/api/v1/auth/login',ca,{method:'POST',body:{login,password:pw}});assert.equal(r.status,200);return r.headers['set-cookie']![0]!.split(';')[0]!};
  child=boot();await ready(child);
  assert.equal((await https(origin,'/display/arena?hall=1',ca)).status,200);
  const projection=()=>https(origin,'/api/v1/robotics/public/displays',ca);
  assert.equal(parse(await projection()).halls[0].state,'NEXT');
  const cookie=await login('demo.manager'),teams=await https(origin,'/api/v1/registration/teams?season=demo-season',ca,{cookie});assert.equal(parse(teams).teams.length,24);
  const detail=await https(origin,'/api/v1/product/teams/fiction-team-0',ca,{cookie});assert.match(parse(detail).roster[0].name,/عضو تجريبي/);
  const judge=await login('demo.judge'),tasks=parse(await https(origin,'/api/v1/product/tasks?kind=ROBOTICS',ca,{cookie:judge})).tasks as {id:string;action:string}[],task=tasks.find(x=>x.action==='JUDGE')!;
  const card=parse(await https(origin,'/api/v1/robotics/tasks/'+task.id+'/card',ca,{cookie:judge}));
  const start=await https(origin,'/api/v1/robotics/tasks/'+task.id+'/attempts/'+card.attemptId+'/start',ca,{method:'POST',body:{},cookie:judge});assert.equal(start.status,200);
  const started=parse(start).startedAt;assert.equal(parse(await projection()).halls[0].state,'LIVE');
  await stop(child);child=boot();await ready(child);
  const resumed=parse(await projection());assert.equal(resumed.halls[0].state,'LIVE');assert.equal(resumed.halls[0].round.startedAt,started);
  const reopened=await login('demo.manager');assert.match(parse(await https(origin,'/api/v1/product/teams/fiction-team-0',ca,{cookie:reopened})).roster[0].name,/عضو تجريبي/);
  // Product recovery factory runs immediately after each start; wait for the two verified manifests.
  let manifests:string[]=[];for(let i=0;i<100;i++){manifests=(await readdir(backupDir)).filter(x=>x.endsWith('.product-recovery.json')).sort();if(manifests.length>=2)break;await new Promise(r=>setTimeout(r,100))}
  assert.ok(manifests.length>=2);await stop(child);child=undefined;
  const dest=join(root,'restored-staging');const restoreReport=JSON.parse(execFileSync(process.execPath,[join(root,'package','restore.mjs'),join(backupDir,manifests.at(-1)!),dest,backupKey,new Date().toISOString()],{encoding:'utf8'}));assert.equal(restoreReport.status,'STAGING_ONLY');
  assert.equal((await readFile(join(dest,'product-registration-key'))).length,32);await assert.rejects(stat(join(dest,'SYNTHETIC_ONLY')),/ENOENT/);
  // Existing DB with missing encryption key is refused, never silently populated with a new unrelated key.
  const keyPath=join(root,'data','product-registration-key');await rm(keyPath);child=boot();await assert.rejects(ready(child),/PRODUCT_KEY_REQUIRED_FOR_EXISTING_DB/);child=undefined;
 }finally{await stop(child);await rm(root,{recursive:true,force:true})}
});

test('LAN launcher generates only a private local temporary CA and starts the packaged product with trusted TLS',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sncms-launcher-'));let child:ChildProcess|undefined;
 try{
  execFileSync(process.execPath,['node_modules/vite/bin/vite.js','build'],{cwd:process.cwd(),stdio:'ignore'});execFileSync(process.execPath,['scripts/package-offline.mjs'],{cwd:process.cwd(),stdio:'ignore'});await cp(resolve('dist/offline'),join(root,'package'),{recursive:true});
  const state=join(root,'private'),port=await freePort(),args=[join(root,'package','start-lan-test.mjs'),'--ip','127.0.0.1','--port',String(port),'--state-dir',state];
  const output=execFileSync(process.execPath,[...args,'--prepare-only'],{encoding:'utf8'});assert.match(output,/SHA-256 fingerprint/);
  const tls=join(state,'tls-127-0-0-1'),ca=await readFile(join(tls,'sncms-test-ca.crt'));
  await assert.rejects(stat(join(tls,'temporary-ca.key')),/ENOENT/);assert.equal((await readFile(join(state,'backup-key.bin'))).length,32);
  const origin='https://127.0.0.1:'+port,pw=randomHex(16),env={...process.env,SNCMS_DEMO_PASSWORD:pw,HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1'};
  child=spawn(process.execPath,args,{cwd:join(root,'package'),env,stdio:['ignore','pipe','pipe']});await ready(child);
  await assert.rejects(https(origin,'/api/v1/health',undefined),/certificate/i);assert.equal((await https(origin,'/api/v1/health',ca)).status,200);
  const auth=await https(origin,'/api/v1/auth/login',ca,{method:'POST',body:{login:'demo.manager',password:pw}});assert.equal(auth.status,200);
  assert.equal((await https(origin,'/display/schedule',ca)).status,200);
  await stop(child);child=undefined;await assert.rejects(stat(join(state,'data','server.lock')),/ENOENT/);
 }finally{await stop(child);await rm(root,{recursive:true,force:true})}
});
