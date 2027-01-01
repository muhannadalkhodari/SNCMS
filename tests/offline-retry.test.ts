import {test} from 'node:test';import assert from 'node:assert/strict';import {OfflineVault,type VaultStorage,type OfflineRecord} from '../src/web/offline/vault.ts';import {retryOfflineRecord} from '../src/web/offline/retry.ts';import {exportUsb,importUsb} from '../src/web/offline/usb.ts';
const pass='synthetic passphrase',r:OfflineRecord={kind:'EVALUATION',taskId:'test-task',ownerId:'test-owner',epochId:'test-epoch',context:{revision:0},draft:'12',command:{expectedRevision:0,epochId:'test-epoch',ruleVersionId:'test-rule',commandUuid:'12345678-1234-1234-1234-123456789abc',value:'12'},state:'PENDING_ACK',updatedAt:new Date().toISOString()};
async function vault(owner=r.ownerId){const m=new Map<string,unknown>(),storage:VaultStorage={get:async k=>m.get(k),put:async(k,v)=>{m.set(k,structuredClone(v))},keys:async()=>[...m.keys()]};const v=new OfflineVault(storage);await v.unlock(pass,owner);return v}
const reply=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
test('exact ACK retry: auth mismatch never transmits, 409 preserves conflict, replay ACK commits once',async()=>{
 const v=await vault();await v.put(r);let posted=0;const mock=(async(url,init)=>{if(String(url).endsWith('/me'))return reply({userId:'wrong'});posted++;return reply({})}) as typeof fetch;
 assert.equal((await retryOfflineRecord(r,v,mock)).reason,'ACCOUNT_MISMATCH');assert.equal(posted,0);assert.equal((await v.list())[0]?.state,'PENDING_ACK');
 const conflict=(async(url)=>String(url).endsWith('/me')?reply({userId:r.ownerId}):reply({},409)) as typeof fetch;
 assert.equal((await retryOfflineRecord(r,v,conflict)).state,'CONFLICT');assert.deepEqual((await v.list())[0]?.command,r.command);
 const v2=await vault();await v2.put(r);const replay=(async(url,init)=>{if(String(url).endsWith('/me'))return reply({userId:r.ownerId});assert.deepEqual(JSON.parse(String(init?.body)),r.command);return reply({id:'receipt',revision:1,replayed:true})}) as typeof fetch;
 assert.equal((await retryOfflineRecord(r,v2,replay)).reason,'REPLAY_ACK');const acknowledged=(await v2.list())[0]!;assert.equal(acknowledged.state,'ACKED');assert.equal(acknowledged.ack?.revision,1);assert.deepEqual(acknowledged.command,r.command);
});
test('encrypted USB import same owner no auth token, duplicate no overwrite and tamper rejected',async()=>{
 const a=await vault(),b=await vault(),c=await vault('different-owner');await a.put(r);const packet=await exportUsb(a,pass);assert.doesNotMatch(packet,/test-owner|test-task|expectedRevision|123456789abc/);
 await assert.rejects(importUsb(b,packet,'incorrect passphrase'),/AUTHENTICATION/);await assert.rejects(importUsb(c,packet,pass),/OWNER_SCOPE/);
 const changed=JSON.parse(packet);changed.cipher=changed.cipher.slice(0,-2)+(changed.cipher.endsWith('aa')?'bb':'aa');await assert.rejects(importUsb(b,JSON.stringify(changed),pass),/INTEGRITY/);
 assert.equal((await importUsb(b,packet,pass)).imported,1);assert.equal((await importUsb(b,packet,pass)).replayed,1);
 const d=await vault();await d.put({...r,command:{...r.command as object,value:'13'}});assert.deepEqual((await importUsb(d,packet,pass)).conflicts,[r.taskId]);
});
