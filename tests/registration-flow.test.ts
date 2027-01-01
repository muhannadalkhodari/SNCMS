import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../src/core/app.ts';
import {createDemoRuntime,demoForm1Headers,demoForm2Headers} from '../src/local/demo.ts';
import {randomHex} from '../src/core/auth/crypto.ts';
import {stmt} from '../src/core/db/port.ts';
import {provisionUser} from '../src/core/auth/service.ts';
import {reviewRoster,lockRoster} from '../src/core/registration/roster.ts';
import {registerPrivateFile,recordConsent} from '../src/core/registration/consent.ts';
import {saveProfileDraft,approveProfileDraft,publicProfileCandidate} from '../src/core/registration/profile.ts';
test('synthetic registration API: auth, masked preview, tamper check, Form1 and Form2 staging, idempotence and no private leak',async()=>{
 const password=randomHex(16),demo=await createDemoRuntime(password),origin='http://127.0.0.1:5173';
 try{
  const app=createApp({mode:'local',version:'test',auth:{service:demo.authService,origin,secureCookies:false},registration:demo.registration});
  assert.equal((await app.request('/api/v1/registration/teams?season=demo-season')).status,401);
  const login=await app.request('/api/v1/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({login:'demo.registrar',password})});assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie')!.split(';')[0]!;
  const input={source:'FORM1',epochId:'demo-epoch',snapshot:{headers:demoForm1Headers,rows:[{values:['test','Synthetic Team','Schools','Demo school','3','TEST CONTACT','0900000000','coach','yes','yes','test@example.invalid'],responseId:'test1'}]}};
  const post=(mode:string,b:unknown,site=origin)=>app.request('/api/v1/registration/imports/'+mode,{method:'POST',headers:{Origin:site,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(b)});
  assert.equal((await post('preview',input,'http://evil.invalid')).status,403);
  assert.equal((await post('preview',{...input,epochId:'wrong'})).status,409);
  const preview=await post('preview',input);assert.equal(preview.status,200);const parsed=await preview.json() as {summary:{candidates:number};previewToken:string};assert.equal(parsed.summary.candidates,1);assert.doesNotMatch(JSON.stringify(parsed),/TEST CONTACT|0900000000|test@example.invalid/);
  assert.equal((await post('stage',{...input,previewToken:'wrong'})).status,409);
  assert.equal((await post('stage',{...input,previewToken:parsed.previewToken})).status,200);
  assert.equal((await post('stage',{...input,previewToken:parsed.previewToken})).status,200);
  const team=(await demo.db.query<{id:string}>(stmt('SELECT id FROM team')))[0]!;
  const finance=await provisionUser(demo.db,'demo.finance',password),admin=await provisionUser(demo.db,'demo.admin',password);
  const at=new Date().toISOString();
  await demo.db.batch([
    ...[[finance,'FINANCE'],[admin,'SEASON_ADMIN']].map(([id,role],i)=>stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)','role-'+i,id!,role!,'demo-season','ACTIVE',at,admin)),
    stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','test-rule','demo-season','fixture','synthetic','{}','APPROVED',admin,at,at),
    stmt('INSERT INTO season_current_rule(season_id,rule_version_id) VALUES(?,?)','demo-season','test-rule')
  ]);
  const financeLogin=await app.request('/api/v1/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({login:'demo.finance',password})});
  const financeCookie=financeLogin.headers.get('set-cookie')!.split(';')[0]!;
  const teamPost=(action:string,body:unknown,authCookie:string)=>app.request('/api/v1/registration/teams/'+team.id+'/'+action,{method:'POST',headers:{Cookie:authCookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const payment={epochId:'demo-epoch',expectedRevision:0,status:'CONFIRMED',amountMinor:100,currency:'SYP',evidenceRef:'synthetic-proof',reasonCode:'TEST_PAYMENT'};
  assert.equal((await teamPost('payment',payment,cookie)).status,404);
  const contact={epochId:'demo-epoch',kind:'FORM2_LINK_SENT',channel:'WHATSAPP',occurredAt:new Date().toISOString()};
  assert.equal((await teamPost('contact',contact,cookie)).status,409);
  assert.equal((await teamPost('payment',payment,financeCookie)).status,200);
  assert.equal((await teamPost('contact',contact,cookie)).status,200);
  const rows=Array<string>(64).fill('');rows[0]='test';rows[1]='Synthetic Team';rows[3]='Schools';rows[4]='0900000000';rows[5]='3';rows[6]='TEST SUPERVISOR';rows[7]='0900000001';rows[8]='coach';rows[9]='yes';rows[62]='test@example.invalid';rows[63]='synthetic-private-ref';
  for(let i=0;i<3;i++){const j=10+i*4;rows[j]='TEST STUDENT '+i;rows[j+1]='2010-01-01';rows[j+2]='Demo school';rows[j+3]='8'}
  const second={source:'FORM2',epochId:'demo-epoch',snapshot:{headers:demoForm2Headers,rows:[{values:rows,responseId:'test2'}]}};
  const secondPreview=await post('preview',second);assert.equal(secondPreview.status,200);const p2=await secondPreview.json() as {previewToken:string;summary:{candidates:number}};assert.equal(p2.summary.candidates,1);
  const secondStage=await post('stage',{...second,previewToken:p2.previewToken});assert.equal(secondStage.status,200);
  const list=await app.request('/api/v1/registration/teams?season=demo-season',{headers:{Cookie:cookie}});const teams=await list.json() as {teams:Record<string,unknown>[]};assert.equal(teams.teams.length,1);assert.equal(teams.teams[0]?.roster_submission_status,'SUBMITTED');
  assert.doesNotMatch(JSON.stringify(teams),/TEST CONTACT|TEST STUDENT|0900000000|test@example.invalid|synthetic-private-ref|2010-01-01/);
  assert.equal((await demo.db.query(stmt('SELECT id FROM roster_submission'))).length,1);
  assert.equal((await demo.db.query(stmt("SELECT id FROM audit_event WHERE action='REGISTRATION_IMPORT'"))).length,3);
  const roster=(await demo.db.query<{id:string}>(stmt('SELECT id FROM roster_submission')))[0]!;
  const adminLogin=await demo.authService.login('demo.admin',password),registrarLogin=await demo.authService.login('demo.registrar',password);if(adminLogin.kind!=='ok'||registrarLogin.kind!=='ok')throw Error();
  const review=await reviewRoster(demo.db,demo.registration.keys,adminLogin.principal,{submissionId:roster.id,expectedTeamRevision:1,epochId:'demo-epoch',evidence:{residency:true,enrolled:true,supervisorAge18:true,supervisorAttendance:true}});
  assert.equal(review.status,'ELIGIBLE');
  const file=await registerPrivateFile(demo.db,{seasonId:'demo-season',privateLocator:'synthetic-private-pdf',checksum:'a'.repeat(64),mime:'application/pdf',byteSize:100});
  for(let ordinal=1;ordinal<=3;ordinal++)await recordConsent(demo.db,registrarLogin.principal,{submissionId:roster.id,epochId:'demo-epoch',ordinal,expectedRevision:0,templateVersion:'v1',fileId:file,evidence:{signer:'GUARDIAN',page1Signed:true,page2Signed:true,identityVerified:true,publicationConsent:true,originalChecked:false}});
  await lockRoster(demo.db,demo.registration.keys,adminLogin.principal,{submissionId:roster.id,reviewId:review.reviewId,expectedTeamRevision:review.teamRevision,epochId:'demo-epoch'});
  await saveProfileDraft(demo.db,registrarLogin.principal,{teamId:team.id,epochId:'demo-epoch',expectedRevision:0,draft:{bio:'Synthetic robotics team',organization:'Demo school',links:['https://www.instagram.com/synthetic-test'],groupPhotoId:null}});
  await approveProfileDraft(demo.db,adminLogin.principal,{teamId:team.id,epochId:'demo-epoch',expectedRevision:1,humanReviewed:true});
  const candidate=await publicProfileCandidate(demo.db,team.id);assert.equal(candidate?.teamName,'Synthetic Team');
  assert.doesNotMatch(JSON.stringify(candidate),/TEST STUDENT|TEST SUPERVISOR|0900000000|test@example.invalid|synthetic-private-pdf/);
 }finally{demo.db.close()}
});
