import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime} from '../src/local/demo.ts';import {seedProductDemo} from '../src/local/product-demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {resultsDesk,resultsAction,publicActiveResults} from '../src/core/product/results.ts';import {stmt} from '../src/core/db/port.ts';
test('active category results review incomplete evidence, role-separated stage, no public draft or early approval',async()=>{
 const pw=randomHex(16),d=await createDemoRuntime(pw);try{
  await seedProductDemo(d.db,pw,new Date(),d.registration.keys);const principal=async(login:string)=>{const r=await d.authService.login('demo.'+login,pw);if(r.kind!=='ok')throw Error();return r.principal};
  const manager=await principal('manager'),results=await principal('results'),publisher=await principal('publisher'),judge=await principal('judge');
  const v=await resultsDesk(d.db,manager,'SCHOOL','LOCAL');assert.equal(v.projection.teams.length,12);assert.ok(v.review.includes('EVENT_NOT_CLOSED'));assert.equal(await publicActiveResults(d.db,'SCHOOL'),null);
  await assert.rejects(resultsDesk(d.db,judge,'SCHOOL','LOCAL'),/NOT_FOUND/);
  await assert.rejects(resultsAction(d.db,manager,'SCHOOL','stage',0,false,'LOCAL'),/NOT_FOUND/);
  await resultsAction(d.db,results,'SCHOOL','stage',0,false,'LOCAL');
  const current=await resultsDesk(d.db,manager,'SCHOOL','LOCAL');assert.equal(current.head?.revision,1);assert.ok(current.head?.review.length);
  await assert.rejects(resultsAction(d.db,manager,'SCHOOL','approve',1,true,'LOCAL'),/RESULT_REVIEW_REQUIRED/);
  await assert.rejects(resultsAction(d.db,publisher,'SCHOOL','publish',1,false,'LOCAL'),/NOT_FOUND/);
  assert.equal((await d.db.query(stmt('SELECT * FROM result_publication'))).length,0);assert.equal(await publicActiveResults(d.db,'SCHOOL'),null);
 }finally{d.db.close()}
});
