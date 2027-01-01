import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDatabase } from '../src/local/db/sqlite.ts';
import { migrate } from '../src/core/db/migrations.ts';
import { AuthService, provisionUser } from '../src/core/auth/service.ts';
import { stmt } from '../src/core/db/port.ts';
import { createApp } from '../src/core/app.ts';
import { randomHex } from '../src/core/auth/crypto.ts';
test('auth: no account creation via HTTP, invalid/valid login, CSRF, hash-only session, revoke, expire, disable, throttle',async()=>{
  const db=new SqliteDatabase(':memory:');let now=new Date('2027-01-01T00:00:00Z');
  try{
    await migrate(db,now.toISOString());
    const password=randomHex(16),user=await provisionUser(db,'test.user',password,now),service=new AuthService(db,()=>now);
    const origin='https://example.invalid';
    const app=createApp({mode:'worker',version:'test',auth:{service,origin,secureCookies:true}});
    const request=(route:string,body:unknown,cookie?:string,site=origin)=>app.request('/api/v1/auth/'+route,{method:'POST',headers:{Origin:site,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});
    assert.equal((await app.request('/api/v1/auth/me')).status,401);
    assert.equal((await request('register',{login:'test2',password})).status,404);
    assert.equal((await request('login',{login:'test.user',password},undefined,'https://evil.invalid')).status,403);
    assert.equal((await request('login',{login:'test.user',password:randomHex(16)})).status,401);
    const res=await request('login',{login:'test.user',password});assert.equal(res.status,200);
    const line=res.headers.get('set-cookie')!;assert.match(line,/HttpOnly/i);assert.match(line,/Secure/i);assert.match(line,/SameSite=Strict/i);
    const cookie=line.split(';')[0]!;const raw=cookie.split('=')[1]!;
    assert.equal((await res.json() as {userId:string}).userId,user);
    const session=await db.query(stmt('SELECT token_hash FROM session'));assert.notEqual(session[0]?.token_hash,raw);
    const account=await db.query(stmt('SELECT password_hash FROM user_account'));assert.notEqual(account[0]?.password_hash,password);
    assert.equal((await app.request('/api/v1/auth/me',{headers:{Cookie:cookie}})).status,200);
    assert.equal((await request('logout',{},cookie,'https://evil.invalid')).status,403);
    assert.equal((await request('logout',{},cookie)).status,204);
    assert.equal((await app.request('/api/v1/auth/me',{headers:{Cookie:cookie}})).status,401);
    const second=await service.login('test.user',password);assert.equal(second.kind,'ok');if(second.kind!=='ok')throw Error();
    now=new Date(now.getTime()+8*60*60*1000+1);assert.equal(await service.authenticate(second.token),null);
    const third=await service.login('test.user',password);assert.equal(third.kind,'ok');if(third.kind!=='ok')throw Error();
    await db.batch([stmt("UPDATE user_account SET state='DISABLED' WHERE id=?",user)]);
    assert.equal(await service.authenticate(third.token),null);
    for(let i=0;i<8;i++)assert.equal((await service.login('unknown.user',password)).kind,'invalid');
    assert.equal((await service.login('unknown.user',password)).kind,'throttled');
  }finally{db.close()}
});

import { Miniflare } from 'miniflare';
import { build } from 'esbuild';
import { D1DatabaseAdapter, type D1Binding } from '../src/worker/db/d1.ts';
test('actual Worker authentication with isolated D1 and same stored verifier',async()=>{
  const bundled=await build({entryPoints:['src/worker/index.ts'],bundle:true,format:'esm',platform:'neutral',write:false});
  const contents=bundled.outputFiles[0]?.text;assert.ok(contents);
  const origin='https://example.invalid';
  const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'auth-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'},AUTH_ORIGIN:{type:'text',value:origin}}}}]});
  try{
    const db=new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding);
    await migrate(db);
    const password=randomHex(16),id=await provisionUser(db,'worker.test',password);
    const res=await mf.dispatchFetch('http://localhost/api/v1/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({login:'worker.test',password})});
    assert.equal(res.status,200,await res.clone().text());
    assert.equal((await res.json() as {userId:string}).userId,id);
    const cookie=res.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await mf.dispatchFetch('http://localhost/api/v1/auth/me',{headers:{Cookie:cookie}})).status,200);
    assert.equal((await mf.dispatchFetch('http://localhost/api/v1/auth/logout',{method:'POST',headers:{Cookie:cookie,Origin:origin}})).status,204);
    assert.equal((await mf.dispatchFetch('http://localhost/api/v1/auth/me',{headers:{Cookie:cookie}})).status,401);
  }finally{await mf.dispose()}
});
