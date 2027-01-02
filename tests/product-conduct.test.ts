import {test} from 'node:test';import assert from 'node:assert/strict';import {createDemoRuntime} from '../src/local/demo.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {provisionUser} from '../src/core/auth/service.ts';import {stmt} from '../src/core/db/port.ts';import {saveEvidence} from '../src/core/product/evidence.ts';import {conductAction,conductTeam,conductDesk} from '../src/core/product/conduct.ts';
test('product conduct needs exact team evidence, warning alone never excludes, independent and append-only committee review',async()=>{
 const pw=randomHex(16),d=await createDemoRuntime(pw),at=new Date().toISOString();try{
 const desk=await provisionUser(d.db,'test.conductdesk',pw),m=await provisionUser(d.db,'test.conductmanager',pw),m2=await provisionUser(d.db,'test.conductmanager2',pw),outsider=await provisionUser(d.db,'test.conductoutsider',pw);
 await d.db.batch([stmt("UPDATE season SET status='ACTIVE' WHERE id='demo-season'"),...[[desk,'APPEALS_DESK'],[m,'SEASON_ADMIN'],[m2,'SEASON_ADMIN']].map(([id,role],i)=>stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)','conduct-role-'+i,id!,role!,'demo-season','ACTIVE',at,m)),stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','test-conduct-rule','demo-season','fixture','synthetic','{}','APPROVED',m,at,at),stmt('INSERT INTO season_current_rule VALUES(?,?)','demo-season','test-conduct-rule'),...[0,1].map(i=>stmt("INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,roster_status,created_at) VALUES(?,?,?,?,?,?,?,'ACCEPTED','LOCKED',?)",'conduct-team-'+i,'demo-season','demo-SCHOOL','T'+i,'Synthetic '+i,'key-'+i,3,at))]);
 const a=await d.authService.login('test.conductdesk',pw),b=await d.authService.login('test.conductmanager',pw),c=await d.authService.login('test.conductmanager2',pw),o=await d.authService.login('test.conductoutsider',pw);if(a.kind!=='ok'||b.kind!=='ok'||c.kind!=='ok'||o.kind!=='ok')throw Error();
 const data=new TextEncoder().encode('%PDF-1.4\n% synthetic committee file\n%%EOF\n'),evidence=await saveEvidence(d.db,d.registration.keys,a.principal,'conduct-team-0','APPEAL',data,'LOCAL'),other=await saveEvidence(d.db,d.registration.keys,a.principal,'conduct-team-1','APPEAL',data,'LOCAL'),decision=await saveEvidence(d.db,d.registration.keys,b.principal,'conduct-team-0','APPEAL_DECISION',data,'LOCAL');
 assert.equal((await conductDesk(d.db,a.principal)).teams.length,2);await assert.rejects(conductDesk(d.db,o.principal),/NOT_FOUND/);
 const body={kind:'WARNING',occurredAt:'2026-12-01T09:00',fileId:evidence.id};
 await assert.rejects(conductAction(d.db,a.principal,'conduct-team-0','record',{...body,fileId:other.id},'LOCAL'),/EVIDENCE_REQUIRED/);
 const warning=await conductAction(d.db,a.principal,'conduct-team-0','record',body,'LOCAL');
 assert.equal((await conductTeam(d.db,b.principal,'conduct-team-0','LOCAL')).eligibility,'REVIEW_REQUIRED');
 const decisionBody={eventId:warning.id,decision:'DISQUALIFY',fileId:decision.id,reviewed:true};
 await assert.rejects(conductAction(d.db,a.principal,'conduct-team-0','decide',decisionBody,'LOCAL'),/NOT_FOUND/);
 const excluded=await conductAction(d.db,b.principal,'conduct-team-0','decide',decisionBody,'LOCAL');
 assert.equal((await conductTeam(d.db,b.principal,'conduct-team-0','LOCAL')).eligibility,'DISQUALIFIED');
 await assert.rejects(conductAction(d.db,c.principal,'conduct-team-0','decide',decisionBody,'LOCAL'),/INDEPENDENT/);
 await assert.rejects(conductAction(d.db,b.principal,'conduct-team-0','decide',{...decisionBody,eventId:excluded.id,decision:'REINSTATE'},'LOCAL'),/INDEPENDENT/);
 await conductAction(d.db,c.principal,'conduct-team-0','decide',{...decisionBody,eventId:excluded.id,decision:'REINSTATE'},'LOCAL');
 const view=await conductTeam(d.db,b.principal,'conduct-team-0','LOCAL');assert.equal(view.eligibility,'ELIGIBLE');assert.equal(view.events.length,3);
 assert.equal((await conductTeam(d.db,b.principal,'conduct-team-1','LOCAL')).eligibility,'ELIGIBLE');
 }finally{d.db.close()}
});
