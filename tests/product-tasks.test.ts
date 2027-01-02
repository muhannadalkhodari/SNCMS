import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime} from '../src/local/demo.ts';import {seedProductDemo} from '../src/local/product-demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {productTasks} from '../src/core/product/tasks.ts';import {visibleTask} from '../src/core/access/policy.ts';import {stmt} from '../src/core/db/port.ts';
test('bulk task projection agrees with scoped policy and no 200-task truncation for chief',async()=>{
 const pw=randomHex(16),d=await createDemoRuntime(pw);try{await seedProductDemo(d.db,pw);for(const login of ['judge','judgeb','chief','research','social','inspector','manager','camera']){
 const session=await d.authService.login('demo.'+login,pw);if(session.kind!=='ok')throw Error();
 const rows=await productTasks(d.db,session.principal,''),candidates=await d.db.query<{id:string}>(stmt("SELECT id FROM scoped_task WHERE assigned_user_id=? AND state='ACTIVE'",session.principal.userId));
 const old=(await Promise.all(candidates.map(x=>visibleTask(d.db,session.principal,x.id)))).filter(x=>x!==null).map(x=>x.id).sort();
 assert.deepEqual(rows.map(x=>x.id).sort(),old);if(login==='chief')assert.ok(rows.length>200);
 }}finally{d.db.close()}
});
