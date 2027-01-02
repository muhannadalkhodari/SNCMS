import {paperRoutes} from '../src/core/paper/http.ts';
import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,readFile} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';import {randomBytes} from 'node:crypto';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {stmt} from '../src/core/db/port.ts';import {seedSyntheticRound} from '../src/local/robotics-demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {provisionUser} from '../src/core/auth/service.ts';import {issuePaper,assignPaperReviewers} from '../src/core/paper/manifest.ts';import {recordPaperScan} from '../src/core/paper/scan-store.ts';import {readPaperReview,submitPaperReview,commitPaperReview} from '../src/core/paper/review.ts';import {createPaperOriginals} from '../src/local/paper-files.ts';import {rasterPaper} from './fixtures/paper-raster.ts';import {refreshReconciliation} from '../src/core/robotics/reconciliation.ts';import {approveRound} from '../src/core/robotics/approval.ts';
const payload=(slot:'A'|'B',ret:'NONE'|'FULL'='NONE')=>({shared:{cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null},teams:[{slot,return:ret,leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]}]});
test('paper original + independent reviewers + exact card command for two judges, mismatch and replay',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sncms-paper-review-')),db=new SqliteDatabase(':memory:');try{
 await migrate(db);const pw=randomHex(16),f=await seedSyntheticRound(db,pw,'DUAL'),a=await provisionUser(db,'paper.reviewer.a',pw),b=await provisionUser(db,'paper.reviewer.b',pw),key=await crypto.subtle.generateKey({name:'HMAC',hash:'SHA-256'},false,['sign','verify']),originals=createPaperOriginals(root,randomBytes(32)),at=new Date().toISOString(),pa=await f.service.login('paper.reviewer.a',pw),pb=await f.service.login('paper.reviewer.b',pw);if(pa.kind!=='ok'||pb.kind!=='ok')throw Error();
 const hasOriginal=async(s:{scan_hash:string})=>!!await originals.get(s.scan_hash);
 const assignments=await db.query<{id:string;role:'A'|'B'}>(stmt('SELECT id,role FROM round_judge_assignment ORDER BY role'));
 for(const assignment of assignments){
  const m=await issuePaper(db,f.c.principal,'demo-chief-task',f.draw.attemptId,assignment.id,0,'LOCAL',key);
  await assert.rejects(assignPaperReviewers(db,f.c.principal,'demo-chief-task',m.id,[a,a],'LOCAL'),/INDEPENDENT/);
  const assigned=await assignPaperReviewers(db,f.c.principal,'demo-chief-task',m.id,[a,b],'LOCAL'),taskA=assigned.taskIds[0]!,taskB=assigned.taskIds[1]!;
  const ids:string[]=[];for(const page of m.pages){const marks=Object.fromEntries(page.layout.groups.map(g=>[g.key,[g.choices[0]!.value]])),img=rasterPaper(page.layout,page.qr,marks),scan=await recordPaperScan(db,pa.principal,taskA,img,page.qr,'local_scan','LOCAL',key);await originals.put(scan.scanHash,img);assert.equal((await originals.get(scan.scanHash))?.width,img.width);ids.push(scan.id);}
  const api=paperRoutes({service:f.service,origin:'http://localhost:8787',secureCookies:false},{db,authority:'LOCAL',syntheticOnly:true,key,originals});
  const headers={Cookie:'sncms_dev_session='+pa.token};
  const imageResponse=await api.request('/tasks/'+taskA+'/original/'+ids[0],{headers});assert.equal(imageResponse.status,200);assert.ok(Number(imageResponse.headers.get('X-Scan-Width'))>=500);assert.ok((await imageResponse.arrayBuffer()).byteLength>1000000);
  const forbidden=await api.request('/tasks/'+taskA+'/original/'+ids[0],{headers:{Cookie:'sncms_dev_session='+f.j.token}});assert.equal(forbidden.status,404);
  const facts=payload(assignment.role);const withEvents={...facts,teams:facts.teams.map(t=>({...t,waterEvents:[{id:'reviewerA_event',startedMs:1000,endedMs:2000}]}))};const body={expectedRevision:0,scanIds:ids,payload:withEvents,originalVerified:true,reasonCode:'ORIGINAL_VISUALLY_REVIEWED'};
  await assert.rejects(submitPaperReview(db,pa.principal,taskA,body,'LOCAL',async()=>false),/ORIGINAL_REQUIRED/);
  await submitPaperReview(db,pa.principal,taskA,body,'LOCAL',hasOriginal);
  assert.equal((await readPaperReview(db,pb.principal,taskB,'LOCAL')).own,null);await assert.rejects(commitPaperReview(db,pa.principal,taskA,'LOCAL',hasOriginal),/CONFLICT/);
  await submitPaperReview(db,pb.principal,taskB,{...body,payload:payload(assignment.role,'FULL')},'LOCAL',hasOriginal);assert.equal((await readPaperReview(db,pb.principal,taskB,'LOCAL')).status,'CONFLICT');await assert.rejects(commitPaperReview(db,pb.principal,taskB,'LOCAL',hasOriginal),/CONFLICT/);
  await submitPaperReview(db,pb.principal,taskB,{...body,expectedRevision:1,payload:{...withEvents,teams:withEvents.teams.map(t=>({...t,waterEvents:[{id:'reviewerB_otherid',startedMs:1000,endedMs:2000}]}))}},'LOCAL',hasOriginal);assert.equal((await readPaperReview(db,pa.principal,taskA,'LOCAL')).status,'MATCHED');
  const c=await commitPaperReview(db,pb.principal,taskB,'LOCAL',hasOriginal);assert.equal(c.replayed,false);assert.equal((await commitPaperReview(db,pb.principal,taskB,'LOCAL',hasOriginal)).replayed,true);
 }
 assert.equal((await db.query(stmt("SELECT id FROM judge_card_rev WHERE source='PAPER'"))).length,2);
 assert.equal((await db.query(stmt('SELECT id FROM round_approval'))).length,0);
 const match=await refreshReconciliation(db,f.c.principal,'demo-chief-task',f.draw.attemptId,'LOCAL');assert.equal(match.status,'MATCHED');const result=await approveRound(db,f.c.principal,'demo-chief-task',f.draw.attemptId,{matchId:match.matchId!,matchRevision:match.revision!,inputDigest:match.inputDigest,reasonCode:'TEST_REVIEW',expectedApprovalRevision:0},'LOCAL');assert.equal(result.scoreCount,2);
 }finally{db.close();await rm(root,{recursive:true,force:true})}
});
