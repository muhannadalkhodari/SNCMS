import {test} from 'node:test';import assert from 'node:assert/strict';import {OfflineVault,type VaultStorage,type OfflineRecord} from '../src/web/offline/vault.ts';
test('encrypted device drafts, owner binding, wrong passphrase, tampering, protected pending command',async()=>{
 const map=new Map<string,unknown>(),storage:VaultStorage={get:async k=>map.get(k),put:async(k,v)=>{map.set(k,structuredClone(v))},keys:async()=>[...map.keys()]},vault=new OfflineVault(storage);
 const pass='test passphrase for vault',r:OfflineRecord={kind:'ROBOTICS',taskId:'synthetic-task',ownerId:'synthetic-owner',epochId:'synthetic-epoch',context:{label:'Synthetic judge context'},draft:{score:7},command:null,state:'DRAFT',updatedAt:new Date().toISOString()};
 await assert.rejects(vault.unlock(pass),/ONLINE_OWNER/);await vault.unlock(pass,r.ownerId);await vault.put(r);assert.deepEqual(await vault.get('ROBOTICS',r.taskId),r);
 assert.doesNotMatch(JSON.stringify([...map]),/synthetic-task|synthetic-owner|Synthetic judge|score/);
 vault.lock();await assert.rejects(vault.list(),/VAULT_LOCKED/);await assert.rejects(vault.unlock('incorrect passphrase'),/LOCKED/);await assert.rejects(vault.unlock(pass,'other-user'),/OWNER_SCOPE/);
 await vault.unlock(pass);const pending={...r,state:'PENDING_ACK' as const,command:{commandUuid:'same-command',state:'SUBMITTED'}};await vault.put(pending);await assert.rejects(vault.put(r),/PENDING_COMMAND_PROTECTED/);await assert.rejects(vault.put({...pending,command:{commandUuid:'new-command'}}),/PENDING_COMMAND_PROTECTED/);
 const slot=[...map.keys()].find(k=>k.startsWith('r:'))!,data=map.get(slot) as {iv:string;cipher:string};map.set(slot,{...data,cipher:data.cipher.slice(0,-2)+(data.cipher.endsWith('aa')?'bb':'aa')});await assert.rejects(vault.get('ROBOTICS',r.taskId),/TAMPERED/);
});
