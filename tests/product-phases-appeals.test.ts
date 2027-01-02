import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime} from '../src/local/demo.ts';import {seedProductDemo} from '../src/local/product-demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {stmt} from '../src/core/db/port.ts';import {publishPhase,publicPhase,phaseDesk} from '../src/core/product/phases.ts';import {appealChoices,receiveProductAppeal,appealReviewInfo,decideProductAppeal} from '../src/core/product/appeals.ts';import {saveEvidence} from '../src/core/product/evidence.ts';
test('manually approved research partial and social counts, closed appeal gates and document-backed independent appeal decisions',async()=>{
 const pw=randomHex(16),d=await createDemoRuntime(pw),now=new Date(),at=now.toISOString();
 try{
 await seedProductDemo(d.db,pw,now,d.registration.keys);
 const mgr=await d.authService.login('demo.manager',pw),desk=await d.authService.login('demo.appeals',pw);if(mgr.kind!=='ok'||desk.kind!=='ok')throw Error();
 const admin=mgr.principal.userId;
 const start=new Date(now.getTime()-60_000).toISOString(),end=new Date(now.getTime()+7_200_000).toISOString();
 await d.db.batch([...['DAY1_START','DAY2_START','DAY1_END','DAY2_END'].map((k,i)=>stmt('INSERT INTO milestone(id,season_id,category_id,rule_version_id,kind,at_utc,created_at) VALUES(?,?,?,?,?,?,?)','test-m-'+i,'demo-season',null,'product-demo-rule',k,i<2?start:end,at)),...([['REPORT','28'],['PRESENTATION','12'],['DISCUSSION','39']] as const).map(([c,n],i)=>stmt('INSERT INTO evaluation_approval(id,season_id,category_id,team_id,department,component,rule_version_id,revision,input_digest,score_n,score_d,approver_id,reason_code,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)','test-phase-a'+i,'demo-season','demo-SCHOOL','fiction-team-0','RESEARCH',c,'product-demo-rule',1,'test-digest-'+i,n,'1',admin,'TEST_REVIEW',at))]);
 assert.equal(await publicPhase(d.db,'SCHOOL','research'),null);
 assert.equal((await phaseDesk(d.db,mgr.principal,'SCHOOL','research','LOCAL',now)).eligible,true);
 const release=await publishPhase(d.db,mgr.principal,'SCHOOL','research',0,'LOCAL',now);assert.equal(release.appealUntil,end);const publicResearch=await publicPhase(d.db,'SCHOOL','research');assert.ok(publicResearch);assert.equal(publicResearch.projection[0]!.report,'28.00');assert.equal(publicResearch.projection[0]!.presentation,'12.00');assert.doesNotMatch(JSON.stringify(publicResearch),/DISCUSSION|39\.00|fiction-team/);
 const social=await publishPhase(d.db,mgr.principal,'SCHOOL','social',0,'LOCAL',now);const revision=await publishPhase(d.db,mgr.principal,'SCHOOL','social',1,'LOCAL',new Date(now.getTime()+1000));assert.equal(revision.appealUntil,social.appealUntil);const pub=await publicPhase(d.db,'SCHOOL','social');assert.equal(pub?.projection[0]!.receivedCount,0);assert.doesNotMatch(JSON.stringify(pub),/report|presentation|score|evidence|links/);
 const choices=await appealChoices(d.db,desk.principal,d.registration.keys,'fiction-team-0',now);assert.equal(choices.sources.find(x=>x.kind==='RESEARCH_REPORT')?.id,release.id);assert.ok(choices.members.length);
 const pdf=new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
 const evidence=await saveEvidence(d.db,d.registration.keys,desk.principal,'fiction-team-0','APPEAL',pdf,'LOCAL');
 const appeal=await receiveProductAppeal(d.db,desk.principal,d.registration.keys,'fiction-team-0',{kind:'RESEARCH_REPORT',sourceId:release.id,representativeId:choices.members[0]!.id,fileId:evidence.id},'LOCAL');
 const decision=await saveEvidence(d.db,d.registration.keys,mgr.principal,'fiction-team-0','APPEAL_DECISION',pdf,'LOCAL');
 assert.equal((await appealReviewInfo(d.db,mgr.principal,appeal.id)).canAccept,true);await assert.rejects(decideProductAppeal(d.db,desk.principal,appeal.id,{decision:'ACCEPTED',fileId:decision.id},'LOCAL'),/NOT_FOUND/);
 const accepted=await decideProductAppeal(d.db,mgr.principal,appeal.id,{decision:'ACCEPTED',fileId:decision.id},'LOCAL');assert.ok(accepted.correctionRef);assert.ok((await d.db.query(stmt('SELECT id FROM evaluation_correction_request WHERE id=?',accepted.correctionRef))).length);
 assert.equal((await appealChoices(d.db,desk.principal,d.registration.keys,'fiction-team-0',new Date(now.getTime()+8_000_000))).sources.length,0);
 }finally{d.db.close()}
});
