import {test} from 'node:test';import assert from 'node:assert/strict';
import {createDemoRuntime,demoForm1Headers,demoForm2Headers} from '../src/local/demo.ts';
import {createApp} from '../src/core/app.ts';import {stmt} from '../src/core/db/port.ts';import {provisionUser} from '../src/core/auth/service.ts';import {randomHex} from '../src/core/auth/crypto.ts';
const pdf=new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
test('product evidence, scoped receipt and roster lock, no public file, direct delivery timestamp and unknown prior time',async()=>{
 const pw=randomHex(16),d=await createDemoRuntime(pw),origin='http://127.0.0.1:5173';
 try{
 const now=new Date().toISOString(),admin=await provisionUser(d.db,'test.admin',pw),finance=await provisionUser(d.db,'test.finance',pw),delivery=await provisionUser(d.db,'test.delivery',pw),outsider=await provisionUser(d.db,'test.outsider',pw);
 await d.db.batch([stmt("UPDATE season SET status='ACTIVE' WHERE id='demo-season'"),...[[admin,'SEASON_ADMIN'],[finance,'FINANCE'],[delivery,'DELIVERY']].map(([id,role],i)=>stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)','test-role-'+i,id!,role!,'demo-season','ACTIVE',now,admin)),stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','test-rule','demo-season','fixture','synthetic','{}','APPROVED',admin,now,now),stmt('INSERT INTO season_current_rule VALUES(?,?)','demo-season','test-rule')]);
 const app=createApp({mode:'local',version:'test',auth:{service:d.authService,origin,secureCookies:false},registration:d.registration,product:{db:d.db,authority:'LOCAL',syntheticOnly:true,registrationKeys:d.registration.keys}});
 const auth=async(login:string)=>{const r=await app.request('/api/v1/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({login,password:pw})});assert.equal(r.status,200);return r.headers.get('set-cookie')!.split(';')[0]!};
 const [registrar,manager,cash,deliver,none]=await Promise.all(['demo.registrar','test.admin','test.finance','test.delivery','test.outsider'].map(auth));
 const post=(path:string,cookie:string,b:unknown)=>app.request('/api/v1'+path,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(b)});
 const get=(path:string,cookie:string)=>app.request('/api/v1/product'+path,{headers:{Cookie:cookie}});
 const stage=async(source:string,headers:string[],rows:{values:string[];responseId:string}[])=>{const b={source,epochId:'demo-epoch',snapshot:{headers,rows}};const v=await post('/registration/imports/preview',registrar!,b);assert.equal(v.status,200);const p=await v.json() as {previewToken:string};assert.equal((await post('/registration/imports/stage',registrar!,{...b,previewToken:p.previewToken})).status,200)};
 await stage('FORM1',demoForm1Headers,[{values:['test','Synthetic Team','Schools','Demo school','3','TEST CONTACT','0900000000','coach','yes','yes','test@example.invalid'],responseId:'test1'}]);
 const team=(await d.db.query<{id:string}>(stmt('SELECT id FROM team')))[0]!.id;
 const upload=async(purpose:string,cookie:string,bytes=pdf)=>app.request('/api/v1/product/evidence/'+team+'/'+purpose,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/pdf'},body:new Uint8Array(bytes)});
 assert.equal((await upload('ROSTER',none!)).status,404);assert.equal((await upload('ROSTER',manager!,new Uint8Array([1,2,3]))).status,409);
 const recordUpload=async(purpose:string,cookie:string)=>{const r=await upload(purpose,cookie);assert.equal(r.status,201,await r.clone().text());return (await r.json() as {id:string}).id};
 const receipt=await recordUpload('RECEIPT',cash!);assert.equal((await get('/evidence/'+receipt,registrar!)).status,200);assert.equal((await get('/evidence/'+receipt,none!)).status,404);
 assert.deepEqual(new Uint8Array(await (await get('/evidence/'+receipt,cash!)).arrayBuffer()),pdf);
 const raw=(await d.db.query<{encrypted_pdf:string}>(stmt("SELECT encrypted_pdf FROM private_product_evidence WHERE file_id=?",receipt)))[0]!.encrypted_pdf;assert.doesNotMatch(raw,/%PDF|25504446/i);
 assert.equal((await post('/product/receipt/'+team+'/confirm',cash!,{fileId:receipt,revision:0,amountMinor:100,currency:'SYP'})).status,201);
 const rows=Array<string>(64).fill('');rows[0]='test';rows[1]='Synthetic Team';rows[3]='Schools';rows[4]='0900000000';rows[5]='3';rows[6]='TEST SUPERVISOR';rows[7]='0900000001';rows[8]='coach';rows[9]='yes';rows[62]='test@example.invalid';rows[63]='synthetic-private-ref';for(let i=0;i<3;i++){const j=10+i*4;rows[j]='TEST STUDENT '+i;rows[j+1]='2010-01-01';rows[j+2]='Demo school';rows[j+3]='8'}
 await stage('FORM2',demoForm2Headers,[{values:rows,responseId:'test2'}]);
 assert.equal((await get('/roster/'+team,none!)).status,404);
 const roster=await recordUpload('ROSTER',manager!),consent=await recordUpload('CONSENT',registrar!);
 const reviewBody={revision:1,fileId:roster,evidence:{residency:true,enrolled:true,supervisorAge18:true,supervisorAttendance:true}};
 assert.equal((await post('/product/roster/'+team+'/review',manager!,{...reviewBody,fileId:receipt})).status,409);
 const verified=await post('/product/roster/'+team+'/review',manager!,reviewBody);assert.equal(verified.status,201,await verified.clone().text());const review=await verified.json() as {reviewId:string;teamRevision:number;status:string};assert.equal(review.status,'ELIGIBLE');
 assert.equal((await post('/product/roster/'+team+'/lock',manager!,{reviewId:review.reviewId,revision:review.teamRevision})).status,409);
 for(let ordinal=1;ordinal<=3;ordinal++){const b={ordinal,revision:0,fileId:consent,templateVersion:'v1',evidence:{signer:'GUARDIAN',page1Signed:true,page2Signed:true,identityVerified:true,publicationConsent:true}};assert.equal((await post('/product/roster/'+team+'/consent',registrar!,b)).status,201);}
 assert.equal((await post('/product/roster/'+team+'/lock',manager!,{reviewId:review.reviewId,revision:review.teamRevision})).status,201);
 assert.equal((await get('/roster/'+team,manager!)).status,200);assert.match(await (await get('/roster/'+team,manager!)).text(),/"locked":true/);
 const file=await recordUpload('DELIVERY',deliver!);const body={kind:'ENGINEERING',revision:0,fileId:file,links:[],direct:true};assert.equal((await post('/product/delivery/'+team+'/receive',deliver!,body)).status,201);
 const source=(await d.db.query<{source_at:string;time_provenance:string}>(stmt('SELECT source_at,time_provenance FROM submission_rev')))[0]!;assert.equal(source.time_provenance,'MANUAL_EVIDENCE');assert.ok(Date.now()-Date.parse(source.source_at)<3000);
 assert.equal((await post('/product/delivery/'+team+'/verify',manager!,{kind:'ENGINEERING',revision:0,accessibility:'VALID',pages:5,contentVerified:true})).status,201);const result=(await d.db.query<{deadline_status:string}>(stmt('SELECT deadline_status FROM submission_verification')))[0]!.deadline_status;assert.equal(result,'REVIEW_REQUIRED');
 assert.equal((await post('/product/delivery/'+team+'/receive',deliver!,{kind:'SOCIAL_C1',revision:0,fileId:null,links:['https://example.invalid/demo'],direct:false})).status,201);
 assert.ok((await d.db.query(stmt("SELECT id FROM submission_rev WHERE time_provenance='UNVERIFIED' AND source_at IS NULL"))).length);
 }finally{d.db.close()}
});
