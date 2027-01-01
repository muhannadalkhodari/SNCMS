import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,readFile,writeFile,stat,readdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomBytes} from 'node:crypto';
import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {stmt} from '../src/core/db/port.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {readOwnCard,writeOwnCard,type CardCommand} from '../src/core/robotics/cards.ts';import {createEncryptedBackup,restoreEncryptedBackup,startBackupSchedule} from '../src/local/db/backup.ts';import {AuthService} from '../src/core/auth/service.ts';
test('encrypted hot backup, alternate restore, no overwrite, corruption and RPO/RTO measurement',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sncms-backup-')),sourcePath=join(root,'original.sqlite'),dest=join(root,'alternate','restored.sqlite'),key=randomBytes(32),db=new SqliteDatabase(sourcePath);let closed=false;
 try{await migrate(db);const pw=randomHex(16),f=await seedSyntheticRound(db,pw),ctx=await readOwnCard(db,f.j.principal,f.staff.judgeTaskIds[0]!);
 const command:CardCommand={taskId:ctx.taskId,attemptId:ctx.attemptId,epochId:ctx.epochId,drawId:ctx.drawId,ruleVersionId:ctx.ruleVersionId,expectedRevision:0,commandUuid:crypto.randomUUID(),state:'SUBMITTED',payload:{shared:{cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null},teams:['A','B'].map(slot=>({slot,return:'NONE',leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]}))}};
 const ack=await writeOwnCard(db,f.j.principal,command,'LOCAL');const start=new Date(),backup=await createEncryptedBackup(db,join(root,'encrypted'),key,start);assert.ok(backup.header.auditCount>0);
 const raw=await readFile(backup.path,'utf8');assert.doesNotMatch(raw,/demo\.judge|password_hash|firstAnimalReleaseMs|SQLite format/);assert.equal((await stat(backup.path)).mode&0o777,0o600);
 const bad=JSON.parse(raw);bad.tag=bad.tag.slice(0,-2)+(bad.tag.endsWith('aa')?'bb':'aa');const corrupted=join(root,'bad.json');await writeFile(corrupted,JSON.stringify(bad));await assert.rejects(restoreEncryptedBackup(corrupted,dest,key,new Date(start.getTime()+120000),true),/AUTHENTICATION/);
 await assert.rejects(restoreEncryptedBackup(backup.path,dest,randomBytes(32),new Date(start.getTime()+120000),true),/AUTHENTICATION/);
 // Run the configured scheduler immediately, await a complete encrypted backup, no real external storage.
 const scheduled=new Promise<void>((resolve,reject)=>{const s=startBackupSchedule(db,join(root,'scheduled'),key,1000,result=>{if(result.ok){void s.stop().then(resolve)}else reject(Error('schedule failed'))})});await scheduled;
 assert.ok((await readdir(join(root,'scheduled'))).some(x=>x.endsWith('.backup.json')));
 db.close();closed=true;
 const report=await restoreEncryptedBackup(backup.path,dest,key,new Date(start.getTime()+120000),true);
 assert.equal(report.rpoMs,120000);assert.ok(report.rtoMs<900000);assert.ok(report.targetMet);assert.equal(report.stagingOnly,true);
 const restored=new SqliteDatabase(dest);try{const cards=await restored.query<{id:string}>(stmt('SELECT id FROM judge_card_rev'));assert.deepEqual(cards.map(r=>r.id),[ack.revisionId]);assert.equal((await restored.query(stmt('SELECT id FROM session WHERE revoked_at IS NULL'))).length,0);assert.equal((await new AuthService(restored).login('demo.judge',pw)).kind,'ok')}finally{restored.close()}
 await assert.rejects(restoreEncryptedBackup(backup.path,dest,key,new Date(start.getTime()+120000),true),/EEXIST/);
 const stale=await restoreEncryptedBackup(backup.path,join(root,'stale.sqlite'),key,new Date(start.getTime()+301000),true);assert.equal(stale.targetMet,false);
 console.log(JSON.stringify({syntheticRpoMs:report.rpoMs,actualRestoreMs:report.rtoMs,auditCount:report.restoredAuditCount}));
 }finally{if(!closed)db.close();await rm(root,{recursive:true,force:true})}
});
