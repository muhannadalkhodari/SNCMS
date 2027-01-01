import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SqliteDatabase} from '../src/local/db/sqlite.ts';
import {migrate} from '../src/core/db/migrations.ts';
import {stmt,type Database} from '../src/core/db/port.ts';
import {AuthService,provisionUser} from '../src/core/auth/service.ts';
import {randomHex} from '../src/core/auth/crypto.ts';
import {deriveImportKeys,encryptPayload} from '../src/core/registration/crypto.ts';
import {reviewRoster,lockRoster,requestRosterChange} from '../src/core/registration/roster.ts';
import {registerPrivateFile,recordConsent,consentStatus} from '../src/core/registration/consent.ts';
import {recordInspection,invalidateInspection,roundPrerequisites,inspect} from '../src/core/operations/inspection.ts';
import {recordSubmission,verifySubmission} from '../src/core/operations/submissions.ts';
import {addMilestone} from '../src/core/operations/milestones.ts';
import {recordAttendance,attendanceSummary,confirmOriginal} from '../src/core/operations/attendance.ts';
import {saveProfileDraft,approveProfileDraft,publicProfileCandidate} from '../src/core/registration/profile.ts';
import type {RosterPayload} from '../src/core/registration/form2.ts';
import {Miniflare} from 'miniflare';
import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
async function scenario(db:Database){
 const now=new Date(),at=now.toISOString(),password=randomHex(16),keys=await deriveImportKeys(crypto.getRandomValues(new Uint8Array(32)));
 await migrate(db,at);
 const a=await provisionUser(db,'reviewer.test',password,now),b=await provisionUser(db,'registrar.test',password,now),service=new AuthService(db);
 const payload:RosterPayload={submitted:'synthetic',initialName:'Test team',finalName:'Final name',categoryLabel:'School',contactPhone:'0900000000',declaredCount:3,members:Array.from({length:3},(_,i)=>({name:'SYNTHETIC MEMBER '+i,birthDateRaw:'2010-01-01',institution:'Synthetic school',gradeRaw:'8'})),supervisor:{name:'SYNTHETIC SUPERVISOR',phone:'0900000001',role:'coach',ageConfirmation:'yes'},email:'test@example.invalid',consentRef:'test-ref'};
 await db.batch([
 stmt('INSERT INTO season(id,slug,title,status,timezone,age_ref_date,created_at) VALUES(?,?,?,?,?,?,?)','s','synthetic','Synthetic','DRAFT','UTC','2027-03-21',at),
 stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','c','s','SCHOOL','Synthetic',3,6,200,'t','t',at),
 stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','r','s','fixture','synthetic',JSON.stringify({robotMaxDimensionMm:300}),'APPROVED',a,at,at),
 stmt('INSERT INTO season_current_rule(season_id,rule_version_id) VALUES(?,?)','s','r'),
 stmt('INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES(?,?,?,?,?,?)','e','s',1,'LOCAL','ACTIVE',at),
 ...[[a,'SEASON_ADMIN'],[b,'REGISTRATION']].map(([u,r],i)=>stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','g'+i,u!,r!,'s','c','ACTIVE',at,a)),
 stmt('INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)','t','s','c','T-test','Test team','test',3,'CANDIDATE',at),
 stmt('INSERT INTO import_run(id,season_id,source_key,source_kind,schema_digest,status,row_count,created_at) VALUES(?,?,?,?,?,?,?,?)','run','s','src','FORM2','fixture','COMMITTED',1,at),
 stmt('INSERT INTO registration_response(id,season_id,run_id,source_key,source_kind,identity_key,fingerprint,category_code,team_id,encrypted_payload,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)','response','s','run','src','FORM2','identity','fingerprint','SCHOOL','t',await encryptPayload(keys,'s:src:identity:fingerprint',payload),'CANDIDATE',at),
 stmt('INSERT INTO roster_submission(id,season_id,team_id,response_id,declared_count,state,created_at) VALUES(?,?,?,?,?,?,?)','roster','s','t','response',3,'SUBMITTED',at)]);
 const admin=await service.login('reviewer.test',password),registration=await service.login('registrar.test',password);assert.equal(admin.kind,'ok');assert.equal(registration.kind,'ok');if(admin.kind!=='ok'||registration.kind!=='ok')throw Error();
 const evidence={residency:true,enrolled:true,supervisorAge18:true,supervisorAttendance:true};
 await assert.rejects(reviewRoster(db,keys,registration.principal,{submissionId:'roster',expectedTeamRevision:1,epochId:'e',evidence}),/NOT_FOUND/);
 await assert.rejects(reviewRoster(db,keys,admin.principal,{submissionId:'roster',expectedTeamRevision:1,epochId:'wrong',evidence}));
 assert.equal((await db.query(stmt('SELECT id FROM roster_review'))).length,0);
 const review=await reviewRoster(db,keys,admin.principal,{submissionId:'roster',expectedTeamRevision:1,epochId:'e',evidence});
 assert.equal(review.status,'ELIGIBLE');
 const lock={submissionId:'roster',reviewId:review.reviewId,expectedTeamRevision:2,epochId:'e'};
 await assert.rejects(lockRoster(db,keys,admin.principal,lock),/PREREQUISITES/);
 await db.batch([stmt('INSERT INTO payment(id,season_id,team_id,review_revision,status,amount_minor,currency,evidence_ref,reason_code,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)','pay','s','t',1,'CONFIRMED',100,'SYP','synthetic-receipt','FIXTURE',a,at)]);
 await assert.rejects(lockRoster(db,keys,admin.principal,lock),/PREREQUISITES/);
 const file=await registerPrivateFile(db,{seasonId:'s',privateLocator:'synthetic-private-locator',checksum:'a'.repeat(64),mime:'application/pdf',byteSize:100},at);
 const proof={signer:'GUARDIAN' as const,page1Signed:true,page2Signed:true,identityVerified:true,publicationConsent:true,originalChecked:false};
 await recordConsent(db,registration.principal,{submissionId:'roster',epochId:'e',ordinal:1,expectedRevision:0,templateVersion:'v1',fileId:file,evidence:{...proof,page2Signed:false}});
 assert.equal((await consentStatus(db,'roster'))?.digitalComplete,false);
 await recordConsent(db,registration.principal,{submissionId:'roster',epochId:'e',ordinal:1,expectedRevision:1,templateVersion:'v1',fileId:file,evidence:proof});
 for(const ordinal of [2,3])await recordConsent(db,registration.principal,{submissionId:'roster',epochId:'e',ordinal,expectedRevision:0,templateVersion:'v1',fileId:file,evidence:proof});
 assert.equal((await consentStatus(db,'roster'))?.digitalComplete,true);
 assert.equal((await consentStatus(db,'roster'))?.originalComplete,false);
 const final=await lockRoster(db,keys,admin.principal,lock);assert.equal(final.teamRevision,3);
 assert.equal((await db.query(stmt('SELECT roster_status,final_name FROM team')))[0]?.roster_status,'LOCKED');
 assert.equal((await db.query(stmt('SELECT roster_status,final_name FROM team')))[0]?.final_name,'Final name');
 assert.equal((await db.query(stmt('SELECT id FROM roster_member'))).length,3);
 assert.doesNotMatch(JSON.stringify(await db.query(stmt('SELECT * FROM roster_member'))),/SYNTHETIC MEMBER/);
 await assert.rejects(lockRoster(db,keys,admin.principal,lock),/LOCK_REVIEW_REQUIRED/);
 const change=await requestRosterChange(db,keys,registration.principal,{submissionId:'roster',expectedTeamRevision:3,epochId:'e',kind:'NAME',proposal:{name:'Proposal'},reasonCode:'TEAM_REQUEST'});
 assert.equal((await db.query(stmt('SELECT status FROM change_request WHERE id=?',change)))[0]?.status,'PENDING');
 assert.equal((await db.query(stmt('SELECT final_name FROM team')))[0]?.final_name,'Final name');
 assert.equal((await db.query(stmt('SELECT id FROM audit_event'))).length,7);
 const receptionist=await provisionUser(db,'reception.test',password,now);
 await db.batch([stmt("UPDATE season SET event_day1=? WHERE id='s'",at.slice(0,10)),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','reception-grant',receptionist,'RECEPTION','s','c','ACTIVE',at,a)]);
 const reception=await service.login('reception.test',password);if(reception.kind!=='ok')throw Error();
 const members=await db.query<{id:string;ordinal:number}>(stmt('SELECT id,ordinal FROM roster_member WHERE team_id=? ORDER BY ordinal','t'));
 const supervisor=(await db.query<{id:string}>(stmt('SELECT id FROM supervisor_assignment WHERE team_id=?','t')))[0]!;
 const attendance={teamId:'t',day:1 as const,expectedRevision:0,state:'PRESENT' as const,checkType:'IN_PERSON' as const,reasonCode:'CHECK_IN',epochId:'e'};
 await assert.rejects(recordAttendance(db,registration.principal,{...attendance,subjectKind:'MEMBER',subjectId:members[0]!.id},'LOCAL'),/NOT_FOUND/);
 await assert.rejects(recordAttendance(db,reception.principal,{...attendance,day:2,subjectKind:'MEMBER',subjectId:members[0]!.id},'LOCAL'),/EVENT_DAY/);
 for(const member of members)await recordAttendance(db,reception.principal,{...attendance,subjectKind:'MEMBER',subjectId:member.id},'LOCAL');
 await recordAttendance(db,reception.principal,{...attendance,subjectKind:'SUPERVISOR',subjectId:supervisor.id},'LOCAL');
 assert.ok((await attendanceSummary(db,'t',1))?.reasons.includes('MISSING_ORIGINAL'));
 for(const member of members)await confirmOriginal(db,reception.principal,{teamId:'t',ordinal:member.ordinal,expectedRevision:member.ordinal===1?2:1,originalPresent:true,epochId:'e'},'LOCAL');
 assert.equal((await attendanceSummary(db,'t',1))?.status,'READY_FOR_INSPECTION');
 await recordAttendance(db,reception.principal,{...attendance,subjectKind:'MEMBER',subjectId:members[0]!.id,expectedRevision:1,state:'ABSENT',checkType:'MANUAL_CORRECTION',reasonCode:'ABSENCE_RECORDED'},'LOCAL');
 const summary=await attendanceSummary(db,'t',1);assert.equal(summary?.present,2);assert.ok(summary?.reasons.includes('TWO_PRESENT_REVIEW'));
 assert.equal((await db.query(stmt('SELECT registration_status FROM team')))[0]?.registration_status,'ACCEPTED');
 await recordAttendance(db,reception.principal,{...attendance,subjectKind:'MEMBER',subjectId:members[0]!.id,expectedRevision:2,state:'PRESENT',checkType:'MANUAL_CORRECTION',reasonCode:'PRESENCE_RECORDED'},'LOCAL');
 const inspector=await provisionUser(db,'inspector.test',password),delivery=await provisionUser(db,'delivery.test',password);
 await db.batch([stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)','inspect-task','s','c','INSPECTION','ACTIVE',inspector,at),stmt('INSERT INTO inspection_assignment(task_id,season_id,category_id,team_id) VALUES(?,?,?,?)','inspect-task','s','c','t'),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)','inspect-grant',inspector,'INSPECTOR','s','c','inspect-task','ACTIVE',at,a),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','delivery-grant',delivery,'DELIVERY','s','c','ACTIVE',at,a)]);
 const i=await service.login('inspector.test',password),d=await service.login('delivery.test',password);if(i.kind!=='ok'||d.kind!=='ok')throw Error();
 const measurements={widthMm:300,lengthMm:299,heightMm:300,manualWireless:true,safeObserved:true},configDigest='b'.repeat(64);
 assert.equal(inspect({...measurements,widthMm:301},300).state,'FAIL');
 const input={taskId:'inspect-task',epochId:'e',expectedRevision:0,configDigest,measurements,sizeLimitMm:300,reasonCode:'INSPECTION_OBSERVED'};
 await assert.rejects(recordInspection(db,registration.principal,input,'LOCAL'),/NOT_FOUND/);
 assert.equal((await recordInspection(db,i.principal,input,'LOCAL')).state,'PASS');
 assert.ok((await roundPrerequisites(db,'t',1,configDigest)).reasons.includes('ENGINEERING_REPORT_REQUIRED'));
 await addMilestone(db,{seasonId:'s',categoryId:null,ruleVersionId:'r',kind:'ENGINEERING',localWallTime:'2027-03-16T00:00:00',dayRelative:null});
 const engineering=await recordSubmission(db,d.principal,{teamId:'t',kind:'ENGINEERING',expectedRevision:0,epochId:'e',sourceAt:at,timeProvenance:'MANUAL_EVIDENCE',fileId:file,links:[],evidenceRef:'synthetic-pdf'},'LOCAL');
 const ver={revisionId:engineering.revisionId,expectedRevision:0,epochId:'e',accessibility:'VALID' as const,boundary:'EXCLUSIVE' as const,reasonCode:'ENGINEERING_REVIEW'};
 assert.equal((await verifySubmission(db,admin.principal,{...ver,engineeringEvidence:{pagesExcludingCover:2,contentVerified:true}},'LOCAL')).completionCandidate,false);
 assert.equal((await verifySubmission(db,admin.principal,{...ver,expectedRevision:1,engineeringEvidence:{pagesExcludingCover:3,contentVerified:true}},'LOCAL')).completionCandidate,true);
 assert.equal((await roundPrerequisites(db,'t',1,configDigest)).eligible,true);
 const changedDigest='c'.repeat(64);
 assert.equal((await invalidateInspection(db,i.principal,{taskId:'inspect-task',epochId:'e',expectedRevision:1,configDigest:changedDigest},'LOCAL')).state,'RECHECK_REQUIRED');
 assert.equal((await roundPrerequisites(db,'t',1,changedDigest)).eligible,false);
 await recordInspection(db,i.principal,{...input,expectedRevision:2,configDigest:changedDigest},'LOCAL');
 assert.equal((await roundPrerequisites(db,'t',1,changedDigest)).eligible,true);
 const profile={bio:'Synthetic educational robotics team',organization:'Demo school',links:['https://www.instagram.com/synthetic-test'],groupPhotoId:null};
 await assert.rejects(saveProfileDraft(db,registration.principal,{teamId:'t',epochId:'e',expectedRevision:0,draft:{...profile,bio:'Call 0900000000'}}),/PROFILE_REVIEW_REQUIRED/);
 await saveProfileDraft(db,registration.principal,{teamId:'t',epochId:'e',expectedRevision:0,draft:profile});
 assert.equal(await publicProfileCandidate(db,'t'),null);
 await approveProfileDraft(db,admin.principal,{teamId:'t',epochId:'e',expectedRevision:1,humanReviewed:true});
 const pub=await publicProfileCandidate(db,'t');assert.equal(pub?.teamName,'Final name');
 assert.doesNotMatch(JSON.stringify(pub),/SYNTHETIC MEMBER|SYNTHETIC SUPERVISOR|0900000000|synthetic-private-locator|test@example.invalid|2010-01-01/);
 await recordConsent(db,registration.principal,{submissionId:'roster',epochId:'e',ordinal:1,expectedRevision:3,templateVersion:'v1',fileId:file,evidence:{...proof,publicationConsent:false}});
 assert.equal(await publicProfileCandidate(db,'t'),null);
 assert.equal((await db.query(stmt('SELECT id FROM write_guard'))).length,0);
}
test('SQLite eligibility review and lock, stale/epoch guard, pending change',async()=>{const db=new SqliteDatabase(':memory:');try{await scenario(db)}finally{db.close()}});
test('D1 eligibility review and lock, stale/epoch guard, pending change',async()=>{const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'roster-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await scenario(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}});
