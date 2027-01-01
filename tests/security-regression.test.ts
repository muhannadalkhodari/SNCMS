import {test} from 'node:test';import assert from 'node:assert/strict';import {createApp} from '../src/core/app.ts';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {AuthService,provisionUser} from '../src/core/auth/service.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {publicProjection} from '../src/core/results/publication.ts';
test('API body cap and security headers, origin/auth gate, unknown routes do not disclose details',async()=>{
 const db=new SqliteDatabase(':memory:');try{await migrate(db);const pw=randomHex(16);await provisionUser(db,'security.synthetic',pw);const origin='http://127.0.0.1:8787',app=createApp({mode:'local',version:'test',auth:{service:new AuthService(db),origin,secureCookies:false}});
 const over=await app.request('/api/v1/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'x'.repeat(513000)});assert.equal(over.status,413);assert.equal(over.headers.get('cache-control'),'no-store');assert.equal(over.headers.get('x-frame-options'),'DENY');
 const bad=await app.request('/api/v1/auth/login',{method:'POST',headers:{Origin:'https://unexpected.invalid','Content-Type':'application/json'},body:JSON.stringify({login:'security.synthetic',password:pw})});assert.equal(bad.status,403);
 const none=await app.request('/api/v1/auth/tasks?season=s');assert.equal(none.status,401);assert.doesNotMatch(await none.text(),/password_hash|token_hash|SELECT/);
 const good=await app.request('/api/v1/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({login:'security.synthetic',password:pw})});assert.equal(good.status,200);assert.match(good.headers.get('set-cookie')??'',/HttpOnly/i);assert.match(good.headers.get('set-cookie')??'',/SameSite=Strict/i);
 const missing=await app.request('/api/v1/certificates/export');assert.equal(missing.status,404);
 }finally{db.close()}
});
test('publication rejects mismatched team and duplicate seat, strips non-public fields',()=>{
 const team={teamCode:'T-SYN',teamName:'Synthetic',robotics:'75.00',research:'90.00',social:'70.00',overall:'78.50',complete:true,ranks:{OVERALL:1,ROBOTICS:1,RESEARCH:1,SOCIAL:1},phone:'0900000000'};
 const projection={category:'SCHOOL',teams:[team],awards:[{track:'OVERALL',place:1,teamCode:team.teamCode,teamName:team.teamName}],camp:[{basis:'OVERALL',teamCode:team.teamCode,teamName:team.teamName}]};
 assert.doesNotMatch(JSON.stringify(publicProjection(projection)),/0900000000|phone/);assert.throws(()=>publicProjection({...projection,camp:[...projection.camp,...projection.camp]}),/DUPLICATE/);assert.throws(()=>publicProjection({...projection,awards:[{...projection.awards[0],teamName:'Other'}]}),/SCOPE/);
});
