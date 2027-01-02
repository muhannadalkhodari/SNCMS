import {productCertificateDesk,productCertificateAction} from '../src/core/product/certificates.ts';
import {stageCertificates,approveCertificates,exportCertificates,operationalReport} from '../src/core/certificates/service.ts';import {deriveImportKeys,encryptPayload} from '../src/core/registration/crypto.ts';
import {signPublicPacket,importPublicPacket,readReplica} from '../src/core/sync/public-replica.ts';
import {publicProjection,stageSyntheticPublication,readPublicResult,readArena} from '../src/core/results/publication.ts';import {createApp} from '../src/core/app.ts';
import {test} from 'node:test';import assert from 'node:assert/strict';
import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {stmt,type Database,type Statement} from '../src/core/db/port.ts';
import {randomHex,hex} from '../src/core/auth/crypto.ts';import {provisionUser,AuthService} from '../src/core/auth/service.ts';import {stageResults,approveResults,closeResults,collectResults} from '../src/core/results/snapshot.ts';import {Miniflare} from 'miniflare';import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
async function scenario(db:Database){
 await migrate(db);const now=new Date(),at=now.toISOString(),pw=randomHex(16),admin=await provisionUser(db,'result.admin',pw),compiler=await provisionUser(db,'result.compiler',pw),publisher=await provisionUser(db,'result.publisher',pw),service=new AuthService(db),s={seasonId:'s',categoryId:'c',ruleVersionId:'r',epochId:'e'},decision={shortageAccepted:true,awardShortagesAccepted:['OVERALL','ROBOTICS','RESEARCH','SOCIAL'],decisionRef:'synthetic_committee',reasonCode:'SYNTHETIC_SHORTAGE'};
 const ops:Statement[]=[
 stmt('INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES(?,?,?,?,?,?)','s','fixture','Synthetic','DRAFT','UTC',at),
 stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','c','s','SCHOOL','Fixture',3,6,200,'test','test',at),
 stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','r','s','fixture','synthetic',JSON.stringify({committeeAllocation:decision}),'APPROVED',admin,at,at),
 stmt('INSERT INTO season_current_rule VALUES(?,?)','s','r'),
 stmt('INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES(?,?,?,?,?,?)','e','s',1,'LOCAL','ACTIVE',at),
 stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','ga',admin,'SEASON_ADMIN','s','c','ACTIVE',at,admin),
 stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','gc',compiler,'RESULTS','s','c','ACTIVE',at,admin),
 stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','gp',publisher,'PUBLISHER','s','c','ACTIVE',at,admin),
 ...['DAY2_END','DAY1_END','SOCIAL_C1','SOCIAL_C2'].map((kind,i)=>stmt('INSERT INTO milestone(id,season_id,category_id,rule_version_id,kind,at_utc,created_at) VALUES(?,?,?,?,?,?,?)','m'+i,'s',null,'r',kind,new Date(now.getTime()-1000).toISOString(),at)),
 stmt("INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,roster_status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",'t','s','c','T-TEST','Synthetic Team','test',3,'ACCEPTED','LOCKED',at),
 ...['RESEARCH_PARTIAL','SOCIAL_COUNT'].map((phase,i)=>stmt('INSERT INTO phase_announcement VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)','phase'+i,'s','c','r',phase,1,'digest','[]',new Date(now.getTime()-7200000).toISOString(),new Date(now.getTime()-3600000).toISOString(),'e',admin,at)),
 stmt('INSERT INTO field_layout VALUES(?,?,?,?,?,?,?)','layout','fixture','digest',2000,1143,'DIGITAL_VERIFIED',at),
 ...['FOREST','FOREST','FOREST','SEA','RIVER','RIVER'].map((group,i)=>stmt('INSERT INTO field_position VALUES(?,?,?,?,?,?)','position'+i,'layout','p'+i,group,i,i)),
 stmt('INSERT INTO venue_resource VALUES(?,?,?,?,?,?)','field','s','FIELD','Fixture',1,1),
 stmt('INSERT INTO schedule_proposal VALUES(?,?,?,?,?,?,?)','proposal','s','r','seed','digest','APPROVED',at)];
 for(let i=0;i<3;i++){
  const id=String(i),start=new Date(now.getTime()-600000-i*10000).toISOString(),end=new Date(now.getTime()-599000-i*10000).toISOString();
  ops.push(stmt('INSERT INTO schedule_slot VALUES(?,?,?,?,?,?,?)','ss'+id,'s','field','proposal',start,end,'ACTIVE'),stmt('INSERT INTO round VALUES(?,?,?,?,?,?,?)','round'+id,'s','c','ss'+id,'NORMAL',i+1,'ENDED'),stmt('INSERT INTO round_slot VALUES(?,?,?,?,?,?,?)','slot'+id,'s','c','round'+id,'SOLO','t',1),
  stmt('INSERT INTO draw VALUES(?,?,?,?,?,?,?,?,?)','draw'+id,'s','c','round'+id,'layout','r','digest',admin,at),...Array.from({length:6},(_,j)=>stmt('INSERT INTO draw_piece VALUES(?,?,?,?,?)','piece'+id+'-'+j,'draw'+id,'p'+j,'position'+j,j<3?'FIRE':'WASTE')),stmt('INSERT INTO draw_seal VALUES(?,?)','draw'+id,at),stmt('INSERT INTO round_attempt(id,season_id,category_id,round_id,draw_id,rule_version_id,epoch_id,attempt_no,state,judges_mode,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)','attempt'+id,'s','c','round'+id,'draw'+id,'r','e',1,'ENDED','SINGLE',at),
  stmt('INSERT INTO shared_match_rev(id,attempt_id,rev,mode,status,input_digest,conflicts_json,breakdown_json,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','match'+id,'attempt'+id,1,'SINGLE','MATCHED','digest'+id,'[]','[]',admin,at),stmt('INSERT INTO round_approval VALUES(?,?,?,?,?,?,?,?)','approval'+id,'attempt'+id,'match'+id,1,'digest'+id,admin,'TEST_REVIEW',at),stmt('INSERT INTO round_score_rev VALUES(?,?,?,?,?,?,?,?)','score'+id,'approval'+id,'slot'+id,'SOLO',150,0,1,'{}'),stmt('INSERT INTO round_announcement VALUES(?,?,?,?,?,?,?,?)','announce'+id,'attempt'+id,'approval'+id,1,'[]',new Date(now.getTime()-7200000).toISOString(),new Date(now.getTime()-6600000).toISOString(),admin));
 }
 for(const [kind,department,component,mark] of [['ENGINEERING',null,null,null],['RESEARCH_REPORT','RESEARCH','REPORT','35'],['RESEARCH_SLIDES','RESEARCH','PRESENTATION','15'],['SOCIAL_C1','SOCIAL','C1','17'],['SOCIAL_C2','SOCIAL','C2','18'],['SOCIAL_C3','SOCIAL','C3','17'],['SOCIAL_C4','SOCIAL','C4','18']] as const){
  ops.push(stmt('INSERT INTO submission VALUES(?,?,?,?,?)','sub'+kind,'s','t',kind,at),stmt('INSERT INTO submission_rev(id,season_id,submission_id,number,source_at,received_at,time_provenance,links_json,evidence_ref,rule_version_id,actor_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)','rev'+kind,'s','sub'+kind,1,new Date(now.getTime()-10000).toISOString(),at,'MANUAL_EVIDENCE','[]','test','r',admin),stmt('INSERT INTO submission_verification(id,season_id,submission_rev_id,revision,reviewer_id,accessibility,deadline_status,completion_candidate,reason_code,checked_at) VALUES(?,?,?,?,?,?,?,?,?,?)','verify'+kind,'s','rev'+kind,1,admin,'VALID','ON_TIME',1,'TEST',at));
  if(department)ops.push(stmt('INSERT INTO evaluation_approval(id,season_id,category_id,team_id,department,component,rule_version_id,revision,input_digest,score_n,score_d,approver_id,reason_code,created_at,submission_rev_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)','eval'+kind,'s','c','t',department,component,'r',1,'digest',mark,'1',admin,'TEST',at,'rev'+kind));
 }
 ops.push(stmt('INSERT INTO evaluation_approval(id,season_id,category_id,team_id,department,component,rule_version_id,revision,input_digest,score_n,score_d,approver_id,reason_code,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)','discussion','s','c','t','RESEARCH','DISCUSSION','r',1,'digest','40','1',admin,'TEST',at));
 await db.batch(ops);const a=await service.login('result.admin',pw),b=await service.login('result.compiler',pw);const pp=await service.login('result.publisher',pw);if(a.kind!=='ok'||b.kind!=='ok'||pp.kind!=='ok')throw Error();
 const candidate=await stageResults(db,b.principal,s,'LOCAL',0,now);assert.deepEqual(candidate.review,[]);assert.equal(candidate.projection.teams[0]?.overall,'78.50');assert.equal(candidate.projection.awards.length,4);assert.equal(candidate.projection.camp.length,1);assert.doesNotMatch(JSON.stringify(candidate.projection),/submission_rev|verification_id|score_n|evidence_ref/);
 const approval={snapshotId:candidate.id,digest:candidate.digest,privacyReviewed:true,privacyRef:'fixture_review',reasonCode:'TEST_APPROVAL'};
 await assert.rejects(approveResults(db,b.principal,s,'LOCAL',approval,now),/NOT_FOUND/);
 await assert.rejects(approveResults(db,a.principal,s,'LOCAL',{...approval,privacyReviewed:false},now),/PRIVACY/);
 const approved=await approveResults(db,a.principal,s,'LOCAL',approval,now);assert.equal(approved.revision,1);
 assert.equal(await readPublicResult(db,'s','c'),null);
 await assert.rejects(stageSyntheticPublication(db,pp.principal,s,'LOCAL',approved.id,true,now),/APPROVAL_REQUIRED/);
 await closeResults(db,a.principal,s,'LOCAL',approved.id,'TEST_CLOSURE',now);
 await assert.rejects(stageSyntheticPublication(db,pp.principal,s,'LOCAL',approved.id,false,now),/NOT_FOUND/);
 await assert.rejects(stageSyntheticPublication(db,a.principal,s,'LOCAL',approved.id,true,now),/NOT_FOUND/);
 const release=await stageSyntheticPublication(db,pp.principal,s,'LOCAL',approved.id,true,now);assert.equal(release.projection.teams[0]?.overall,'78.50');
 const publicResult=await readPublicResult(db,'s','c');assert.equal(publicResult?.revision,1);
 const signing=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']),packet=await signPublicPacket(db,'s','c',signing.privateKey);
 assert.doesNotMatch(JSON.stringify(packet),/password_hash|submission_rev|evidence_ref|actor_id|approval_id/);
 await assert.rejects(importPublicPacket(db,{...packet,packet:{...packet.packet,revision:9}},signing.publicKey),/SIGNATURE/);
 assert.equal((await importPublicPacket(db,packet,signing.publicKey)).replayed,false);assert.equal((await importPublicPacket(db,packet,signing.publicKey)).replayed,true);
 assert.equal((await readReplica(db,'s','c'))?.projection.teams[0]?.overall,'78.50');
 const sign=async(p:typeof packet.packet)=>({packet:p,signature:hex(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signing.privateKey,new TextEncoder().encode(JSON.stringify(p)))))});
 await assert.rejects(importPublicPacket(db,await sign({...packet.packet,sourceEpochNo:2}),signing.publicKey),/CONFLICT/);
 const newPacket=await sign({...packet.packet,revision:2,sourceEpochNo:2});await importPublicPacket(db,newPacket,signing.publicKey);
 await assert.rejects(importPublicPacket(db,packet,signing.publicKey),/STALE/);

 const mirror=new SqliteDatabase(':memory:');try{await migrate(mirror);await importPublicPacket(mirror,packet,signing.publicKey);assert.equal((await mirror.query(stmt('SELECT id FROM user_account'))).length,0);assert.equal((await mirror.query(stmt('SELECT id FROM team'))).length,0);assert.ok(await readReplica(mirror,'s','c'))}finally{mirror.close()}

 const dirty={...candidate.projection,privatePhone:'00000000',teams:candidate.projection.teams.map(t=>({...t,secret:'private'}))};assert.doesNotMatch(JSON.stringify(publicProjection(dirty)),/private|secret|00000000/);
 const api=createApp({mode:'local',version:'test',auth:{service,origin:'http://127.0.0.1:1234',secureCookies:false},evaluation:{db,authority:'LOCAL',syntheticOnly:true}});
 const response=await api.request('/api/v1/evaluation/public/results/s/c');assert.equal(response.status,200);assert.doesNotMatch(await response.text(),/approval_id|input_digest|private|receipt/);
 assert.equal((await api.request('/api/v1/evaluation/public/results/s/other')).status,404);
 const csv=await api.request('/api/v1/evaluation/public/export/csv/s/c');assert.equal(csv.status,200);assert.match(csv.headers.get('Content-Disposition')??'',/v2.csv/);assert.match(await csv.text(),/78.50/);const xlsx=await api.request('/api/v1/evaluation/public/export/xlsx/s/c');assert.equal(xlsx.status,200);assert.deepEqual([...new Uint8Array(await xlsx.arrayBuffer()).slice(0,4)],[80,75,3,4]);
 assert.ok(await readArena(db,'s','c'));

 await assert.rejects(db.batch([stmt('UPDATE result_snapshot SET input_digest=? WHERE id=?','changed',candidate.id)]));
 const certKeys={roster:await deriveImportKeys(crypto.getRandomValues(new Uint8Array(32)))};
 await db.batch([stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','cert-admin',compiler,'SEASON_ADMIN','s','c','ACTIVE',at,admin),
 stmt('INSERT INTO import_run VALUES(?,?,?,?,?,?,?,?)','cert-run','s','fixture','FORM2','digest','COMMITTED',1,at),
 stmt('INSERT INTO registration_response(id,season_id,run_id,source_key,source_kind,identity_key,fingerprint,team_id,encrypted_payload,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)','cert-response','s','cert-run','fixture','FORM2','ident','fp','t','encrypted','CANDIDATE',at),
 stmt('INSERT INTO roster_submission(id,season_id,team_id,response_id,declared_count,state,created_at) VALUES(?,?,?,?,?,?,?)','cert-roster','s','t','cert-response',3,'ACCEPTED',at),
 stmt('INSERT INTO roster_review VALUES(?,?,?,?,?,?,?,?,?,?)','cert-review','s','t','cert-roster',1,'LOCKED','[]',admin,'r',at),
 stmt('INSERT INTO roster_member VALUES(?,?,?,?,?,?,?)','cert-member','s','t','cert-review',1,await encryptPayload(certKeys.roster,'s:t:cert-review:cert-member',{name:'طالب تجريبي',phone:'0900000000'}),at),
 stmt('INSERT INTO file_ref VALUES(?,?,?,?,?,?,?,?)','cert-file','s','private_fixture','digest','application/pdf',100,'PRIVATE',at),
 stmt('INSERT INTO consent_record VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)','cert-consent','s','t','cert-roster',1,1,'v1','cert-file','GUARDIAN',1,1,1,1,1,admin,at),
 stmt('INSERT INTO attendance VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)','cert-attend','s','t','cert-review',1,'MEMBER','cert-member',1,'PRESENT','IN_PERSON','TEST',admin,at)]);
 const cert=await stageCertificates(db,b.principal,{seasonId:'s',categoryId:'c',epochId:'e'},approved.id,'PARTICIPATION',certKeys,'LOCAL',now);assert.equal(cert.count,1);
 assert.doesNotMatch(JSON.stringify(await db.query(stmt('SELECT * FROM certificate_entry'))),/طالب تجريبي|0900000000/);
 await assert.rejects(exportCertificates(db,a.principal,cert.id,certKeys,'LOCAL',now),/APPROVAL_REQUIRED/);
 await assert.rejects(approveCertificates(db,b.principal,cert.id,'fixture_review',true,certKeys,'LOCAL',now),/APPROVAL_REQUIRED/);
 await approveCertificates(db,a.principal,cert.id,'fixture_review',true,certKeys,'LOCAL',now);
 const printable=await exportCertificates(db,a.principal,cert.id,certKeys,'LOCAL',now);assert.match(printable.html,/طالب تجريبي/);assert.doesNotMatch(printable.html,/0900000000|birthDateRaw|identity_key/);assert.equal(printable.privateOnly,true);
 assert.equal((await operationalReport(db,a.principal,{seasonId:'s',categoryId:'c',epochId:'e'},'LOCAL',now)).approvedCertificateBatches,1);
 const awards=await stageCertificates(db,b.principal,{seasonId:'s',categoryId:'c',epochId:'e'},approved.id,'AWARDS',certKeys,'LOCAL',now);assert.equal(awards.count,4);
 await db.batch([stmt("UPDATE season SET status='ACTIVE' WHERE id='s'")]);
 const desk=await productCertificateDesk(db,a.principal,'SCHOOL','LOCAL');assert.equal(desk.resultRevision,1);
 await assert.rejects(productCertificateDesk(db,pp.principal,'SCHOOL','LOCAL'),/NOT_FOUND/);
 const preview=await productCertificateAction(db,a.principal,certKeys.roster,'SCHOOL','preview',{batchId:awards.id},'LOCAL');assert.match(JSON.stringify(preview),/Synthetic Team/);
 await assert.rejects(productCertificateAction(db,b.principal,certKeys.roster,'SCHOOL','approve',{batchId:awards.id,confirmed:true},'LOCAL'),/APPROVAL_REQUIRED/);
 await assert.rejects(productCertificateAction(db,a.principal,certKeys.roster,'SCHOOL','stage',{kind:'AWARDS',resultRevision:99},'LOCAL'),/RESULT_REQUIRED/);
 await productCertificateAction(db,a.principal,certKeys.roster,'SCHOOL','approve',{batchId:awards.id,confirmed:true},'LOCAL');
 const privateFile=await productCertificateAction(db,a.principal,certKeys.roster,'SCHOOL','export',{batchId:awards.id},'LOCAL');assert.match(JSON.stringify(privateFile),/Synthetic Team/);
 const next=await stageResults(db,b.principal,s,'LOCAL',1,now);assert.equal(next.revision,2);assert.equal((await readPublicResult(db,'s','c'))?.revision,1);
 await db.batch([stmt('UPDATE team SET final_name=?,revision=2 WHERE id=?','Synthetic Changed','t')]);
 await assert.rejects(approveResults(db,a.principal,s,'LOCAL',{...approval,snapshotId:next.id,digest:next.digest},now),/STALE_RESULT_INPUT/);
 assert.equal((await db.query(stmt('SELECT id FROM result_approval'))).length,1);
 assert.notEqual((await collectResults(db,s,'LOCAL',now)).digest,next.digest);
}
test('SQLite immutable snapshot, approval and correction stale gate',async()=>{const db=new SqliteDatabase(':memory:');try{await scenario(db)}finally{db.close()}});
test('D1 immutable snapshot, approval and correction stale gate',async()=>{const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'result-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await scenario(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}});
