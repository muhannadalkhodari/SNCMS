import {test} from 'node:test';import assert from 'node:assert/strict';import {scanPaper,decodePaperQr} from '../src/core/paper/scanner.ts';import {layoutPages} from '../src/core/paper/templates.ts';import {rasterPaper} from './fixtures/paper-raster.ts';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';import {issuePaper} from '../src/core/paper/manifest.ts';import {recordPaperScan} from '../src/core/paper/scan-store.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {provisionUser} from '../src/core/auth/service.ts';import {stmt} from '../src/core/db/port.ts';
const qr='SNC1:00000000-0000-0000-0000-000000000001:'+'a'.repeat(64),layout=layoutPages('SCHOOL','NORMAL','A',[{pieceCode:'P1',kind:'FIRE',positionCode:'F1'}])[0]!;
const first=Object.fromEntries(layout.groups.map(g=>[g.key,[g.choices[0]!.value]]));
test('QR, fiducials and OMR calibrated reading, ambiguous/blank/multiple never guessed',async()=>{
 const img=rasterPaper(layout,qr,first);assert.equal(decodePaperQr(img),qr);const result=await scanPaper(img,layout,qr);assert.equal(result.status,'REVIEW_REQUIRED');assert.ok(result.reads.every(r=>r.state==='READ'));assert.equal(result.scanHash.length,64);assert.ok(result.writtenKeys.length);
 const key=layout.groups[0]!.key,multi={...first,[key]:['NONE','A']};const conflict=await scanPaper(rasterPaper(layout,qr,multi),layout,qr);assert.equal(conflict.reads[0]?.state,'MULTIPLE');assert.equal(conflict.reads[0]?.value,null);
 const blank={...first,[key]:[]};assert.equal((await scanPaper(rasterPaper(layout,qr,blank),layout,qr)).reads[0]?.state,'BLANK');
 assert.equal((await scanPaper(rasterPaper(layout,qr,blank,{partial:key}),layout,qr)).reads[0]?.state,'UNCERTAIN');
 await assert.rejects(scanPaper(rasterPaper(layout,qr,first,{skipCorner:true}),layout,qr),/CALIBRATION/);
 await assert.rejects(scanPaper(img,layout,qr.replace(/a$/,'b')),/WRONG_PAGE/);
 assert.ok((await scanPaper(rasterPaper(layout,qr,first,{skew:.005}),layout,qr)).reads.every(r=>r.state==='READ'));
});
test('authorized paper scan immutable evidence, duplicate hash idempotent, no score accepted',async()=>{
 const db=new SqliteDatabase(':memory:');try{await migrate(db);const pw=randomHex(16),f=await seedSyntheticRound(db,pw),key=await crypto.subtle.generateKey({name:'HMAC',hash:'SHA-256'},false,['sign','verify']),a=(await db.query<{id:string}>(stmt('SELECT id FROM round_judge_assignment')))[0]!,m=await issuePaper(db,f.c.principal,'demo-chief-task',f.draw.attemptId,a.id,0,'LOCAL',key),page=m.pages[0]!,reviewer=await provisionUser(db,'demo.paper',pw),at=new Date().toISOString();
 await db.batch([stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)','paper-task',f.season,f.category,'PAPER','ACTIVE',reviewer,at),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)','paper-grant',reviewer,'PAPER_REVIEWER',f.season,f.category,'paper-task','ACTIVE',at,reviewer),stmt('INSERT INTO paper_review_scope VALUES(?,?)','paper-task',m.id)]);
 const login=await f.service.login('demo.paper',pw);if(login.kind!=='ok')throw Error();const choices=Object.fromEntries(page.layout.groups.map(g=>[g.key,[g.choices[0]!.value]])),img=rasterPaper(page.layout,page.qr,choices);
 await assert.rejects(recordPaperScan(db,f.j.principal,'paper-task',img,page.qr,'scan-fixture','LOCAL',key),/NOT_FOUND/);
 const r=await recordPaperScan(db,login.principal,'paper-task',img,page.qr,'scan-fixture','LOCAL',key);assert.equal(r.status,'REVIEW_REQUIRED');assert.equal((await recordPaperScan(db,login.principal,'paper-task',img,page.qr,'scan-fixture','LOCAL',key)).replayed,true);
 assert.equal((await db.query(stmt('SELECT id FROM judge_card_rev'))).length,0);await assert.rejects(db.batch([stmt('UPDATE paper_scan SET scan_hash=? WHERE id=?','tamper',r.id)]),/IMMUTABLE/);
 }finally{db.close()}
});
