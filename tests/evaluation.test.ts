import {recordConduct,conductEligibility,readConduct} from '../src/core/evaluation/conduct.ts';
import {receiveAppeal,decideAppeal,roundAppealWindow} from '../src/core/evaluation/appeals.ts';import {stageResearchPartial,researchPartialProjection,phaseAppealOpen} from '../src/core/evaluation/phases.ts';
import {test} from 'node:test';import assert from 'node:assert/strict';import {SqliteDatabase} from '../src/local/db/sqlite.ts';import {migrate} from '../src/core/db/migrations.ts';import {stmt,type Database} from '../src/core/db/port.ts';import {randomHex} from '../src/core/auth/crypto.ts';import {provisionUser,AuthService} from '../src/core/auth/service.ts';import {researchScore,researchTotal,aggregateExact} from '../src/core/evaluation/research.ts';import {exact,frac,display,compare,decimal,fromExact} from '../src/core/evaluation/exact.ts';import {writeEvaluationCard,readEvaluationCard,readEvaluationReview,approveEvaluation} from '../src/core/evaluation/cards.ts';import {Miniflare} from 'miniflare';import {D1DatabaseAdapter,type D1Binding} from '../src/worker/db/d1.ts';
test('35/15/50 exact, 78 total, fraction policy and no assumed average',()=>{
 assert.deepEqual(researchTotal(researchScore('REPORT','28'),researchScore('PRESENTATION','12'),researchScore('DISCUSSION','38')),exact(frac(78n)));
 assert.throws(()=>researchScore('REPORT','35.0001'),/BOUND/);
 assert.equal(aggregateExact([researchScore('REPORT','27'),researchScore('REPORT','29')],35,null).reason,'AGGREGATION_POLICY_REQUIRED');
 assert.equal(aggregateExact([researchScore('REPORT','27.5')],35,null).reason,'SCORE_QUANTUM_REQUIRED');
 const p={method:'MEAN' as const,decisionRef:'synthetic',quantum:'0.5'};assert.deepEqual(aggregateExact([researchScore('REPORT','27'),researchScore('REPORT','28')],35,p).value,exact(frac(55n,2n)));
 assert.equal(display(decimal('78.501')),display(decimal('78.504')));assert.equal(compare(decimal('78.501'),decimal('78.504')),-1);
});
async function scenario(db:Database){
 await migrate(db);const pw=randomHex(16),at=new Date().toISOString(),j=await provisionUser(db,'judge.research',pw),k=await provisionUser(db,'judge.second',pw),c=await provisionUser(db,'chief.research',pw),service=new AuthService(db);
 await db.batch([stmt('INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES(?,?,?,?,?,?)','s','synthetic','Test','DRAFT','UTC',at),stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','c','s','SCHOOL','Test',3,6,200,'t','t',at),stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','r','s','fixture','synthetic','{}','APPROVED',c,at,at),stmt('INSERT INTO season_current_rule(season_id,rule_version_id) VALUES(?,?)','s','r'),stmt('INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES(?,?,?,?,?,?)','e','s',1,'LOCAL','ACTIVE',at),
 stmt('INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)','team','s','c','test','Synthetic','test',3,'ACCEPTED',at),
 ...([[j,'j1','RESEARCH_JUDGE','REPORT'],[k,'j2','RESEARCH_JUDGE','REPORT'],[c,'cr','COMPETITION_CHIEF','REPORT'],[j,'jp','RESEARCH_JUDGE','PRESENTATION'],[c,'cp','COMPETITION_CHIEF','PRESENTATION']] as const).flatMap(([user,task,role,component],i)=>[stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',task,'s','c','RESEARCH','ACTIVE',user,at),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)','g'+i,user,role,'s','c',task,'ACTIVE',at,c),stmt('INSERT INTO '+(role==='COMPETITION_CHIEF'?'evaluation_chief_scope':'evaluation_assignment')+'(task_id,season_id,category_id,team_id,department,component,rule_version_id) VALUES(?,?,?,?,?,?,?)',task,'s','c','team','RESEARCH',component,'r')])]);
 const a=await service.login('judge.research',pw),b=await service.login('judge.second',pw),chief=await service.login('chief.research',pw);if(a.kind!=='ok'||b.kind!=='ok'||chief.kind!=='ok')throw Error();
 const command=(value:string)=>({expectedRevision:0,epochId:'e',ruleVersionId:'r',commandUuid:crypto.randomUUID(),value});
 await assert.rejects(readEvaluationCard(db,b.principal,'j1','LOCAL'),/NOT_FOUND/);
 const one=command('28');await writeEvaluationCard(db,a.principal,'j1',one,'LOCAL');assert.equal((await writeEvaluationCard(db,a.principal,'j1',one,'LOCAL')).replayed,true);
 assert.equal((await readEvaluationReview(db,chief.principal,'cr','LOCAL')).candidate.status,'PENDING');
 await writeEvaluationCard(db,b.principal,'j2',command('28'),'LOCAL');const review=await readEvaluationReview(db,chief.principal,'cr','LOCAL');assert.equal(review.candidate.reason,'AGGREGATION_POLICY_REQUIRED');
 await assert.rejects(approveEvaluation(db,chief.principal,'cr',{inputDigest:review.inputDigest,reasonCode:'TEST_REVIEW'},'LOCAL'),/REVIEW_REQUIRED/);
 await writeEvaluationCard(db,a.principal,'jp',command('12'),'LOCAL');const pr=await readEvaluationReview(db,chief.principal,'cp','LOCAL');assert.equal(pr.candidate.status,'READY');const app=await approveEvaluation(db,chief.principal,'cp',{inputDigest:pr.inputDigest,reasonCode:'TEST_REVIEW'},'LOCAL');assert.equal(fromExact(app.score).n,12n);
 await assert.rejects(writeEvaluationCard(db,a.principal,'jp',{...command('13'),expectedRevision:1},'LOCAL'),/CORRECTION_REQUIRED/);
 const desk=await provisionUser(db,'desk.appeal',pw);
 const now=new Date(),start=new Date(now.getTime()-1000).toISOString(),end=new Date(now.getTime()+7200000).toISOString();
 await db.batch([
 stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','desk',desk,'APPEALS_DESK','s','c','ACTIVE',at,c),
 stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)','admin',c,'SEASON_ADMIN','s','c','ACTIVE',at,c),
 ...[['DAY1_START',start],['DAY1_END',end]].map(([kind,time],i)=>stmt('INSERT INTO milestone(id,season_id,category_id,rule_version_id,kind,at_utc,created_at) VALUES(?,?,?,?,?,?,?)','p'+i,'s',null,'r',kind!,time!,at)),
 stmt("UPDATE team SET roster_status='LOCKED' WHERE id='team'"),
 stmt("INSERT INTO import_run VALUES(?,?,?,?,?,?,?,?)",'run','s','src','FORM2','digest','COMMITTED',1,at),
 stmt('INSERT INTO registration_response(id,season_id,run_id,source_key,source_kind,identity_key,fingerprint,team_id,encrypted_payload,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)','response','s','run','src','FORM2','identity','fingerprint','team','encrypted','CANDIDATE',at),
 stmt('INSERT INTO roster_submission(id,season_id,team_id,response_id,declared_count,state,created_at) VALUES(?,?,?,?,?,?,?)','roster','s','team','response',3,'ACCEPTED',at),
 stmt('INSERT INTO roster_review VALUES(?,?,?,?,?,?,?,?,?,?)','locked','s','team','roster',1,'LOCKED','[]',c,'r',at),
 stmt('INSERT INTO roster_member VALUES(?,?,?,?,?,?,?)','member','s','team','locked',1,'encrypted',at)
 ]);
 const d=await service.login('desk.appeal',pw);if(d.kind!=='ok')throw Error();
 const scope={seasonId:'s',categoryId:'c',ruleVersionId:'r',epochId:'e'};
 const snapshot=await stageResearchPartial(db,chief.principal,scope,0,'LOCAL',now);
 const input={kind:'RESEARCH_PRESENTATION' as const,sourceId:snapshot.id,teamId:'team',representativeId:'member',reasonCode:'ARITHMETIC_ERROR',evidenceRef:'receipt_test'};
 await assert.rejects(receiveAppeal(db,d.principal,{...input,representativeId:'stranger'},'LOCAL',now),/REPRESENTATIVE/);
 await assert.rejects(receiveAppeal(db,d.principal,input,'LOCAL',new Date(Date.parse(end)+1)),/WINDOW/);
 await assert.rejects(receiveAppeal(db,a.principal,input,'LOCAL',now),/NOT_FOUND/);
 const appeal=await receiveAppeal(db,d.principal,input,'LOCAL',now);
 await assert.rejects(decideAppeal(db,d.principal,appeal.id,{decision:'ACCEPTED',reasonCode:'TEST_REVIEW',decisionRef:'synthetic'},'LOCAL',now),/REVIEW_REQUIRED/);
 const decision=await decideAppeal(db,chief.principal,appeal.id,{decision:'ACCEPTED',reasonCode:'TEST_REVIEW',decisionRef:'synthetic'},'LOCAL',now);assert.ok(decision.correctionRef);
 assert.equal((await researchPartialProjection(db,scope)).projection[0]?.presentation,null);
 await writeEvaluationCard(db,a.principal,'jp',{...command('13'),expectedRevision:1},'LOCAL');
 const corrected=await readEvaluationReview(db,chief.principal,'cp','LOCAL');
 const revised=await approveEvaluation(db,chief.principal,'cp',{inputDigest:corrected.inputDigest,reasonCode:'CORRECTED'},'LOCAL');
 assert.equal(revised.score.numerator,'13');assert.equal((await researchPartialProjection(db,scope)).projection[0]?.presentation,'13.00');
 assert.equal((await db.query(stmt('SELECT id FROM evaluation_approval WHERE component=?','PRESENTATION'))).length,2);
 assert.equal((await db.query(stmt('SELECT id FROM internal_notice'))).length,1);
 const observation={kind:'WARNING' as const,reasonCode:'SUPERVISOR_WARNING',evidenceRef:'incident_test',occurredAt:now.toISOString()};
 const warning=await recordConduct(db,d.principal,'team',observation,'LOCAL',now);
 assert.equal(await conductEligibility(db,'team','r'),'REVIEW_REQUIRED');
 await assert.rejects(recordConduct(db,d.principal,'team',{...observation,decision:'DISQUALIFY'},'LOCAL',now),/NO_AUTOMATIC/);
 const committeeInput={...observation,kind:'COMMITTEE_DECISION' as const,decision:'DISQUALIFY' as const,priorEventId:warning.id,committeeReviewed:true};
 await assert.rejects(recordConduct(db,d.principal,'team',committeeInput,'LOCAL',now),/NOT_FOUND/);
 const exclusion=await recordConduct(db,chief.principal,'team',committeeInput,'LOCAL',now);assert.equal(await conductEligibility(db,'team','r'),'DISQUALIFIED');
 await assert.rejects(readConduct(db,a.principal,'team','LOCAL'),/NOT_FOUND/);
 assert.equal((await readConduct(db,d.principal,'team','LOCAL')).length,2);
 assert.equal((await db.query(stmt('SELECT registration_status FROM team WHERE id=?','team')))[0]?.registration_status,'ACCEPTED');
 await assert.rejects(db.batch([stmt('UPDATE conduct_event SET decision=? WHERE id=?','REINSTATE',exclusion.id)]));
 const window=roundAppealWindow(now.toISOString());assert.equal(phaseAppealOpen(window,new Date(now.getTime()+600000).toISOString()),true);assert.equal(phaseAppealOpen(window,new Date(now.getTime()+600001).toISOString()),false);
 await db.batch([...[[j,'sj','SOCIAL_JUDGE'],[c,'sc','COMPETITION_CHIEF']].flatMap(([user,task,role],i)=>[stmt('INSERT INTO scoped_task(id,season_id,category_id,kind,state,assigned_user_id,created_at) VALUES(?,?,?,?,?,?,?)',task!,'s','c','SOCIAL','ACTIVE',user!,at),stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,category_id,task_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)','sg'+i,user!,role!,'s','c',task!,'ACTIVE',at,c),stmt('INSERT INTO '+(role==='COMPETITION_CHIEF'?'evaluation_chief_scope':'evaluation_assignment')+'(task_id,season_id,category_id,team_id,department,component,rule_version_id) VALUES(?,?,?,?,?,?,?)',task!,'s','c','team','SOCIAL','C2','r')])]);
 const criteria={task:'6',work:'4',clarity:'5',accuracy:'3',mention:true,bothTags:true,description:true};
 const soc=await writeEvaluationCard(db,a.principal,'sj',{...command('0'),value:criteria},'LOCAL');assert.equal(soc.score.numerator,'21');
 const socReview=await readEvaluationReview(db,chief.principal,'sc','LOCAL');assert.equal(socReview.candidate.display,'21.00');
 await approveEvaluation(db,chief.principal,'sc',{inputDigest:socReview.inputDigest,reasonCode:'TEST_REVIEW'},'LOCAL');
}
test('SQLite scoped research cards and Q03 merge gate',async()=>{const db=new SqliteDatabase(':memory:');try{await scenario(db)}finally{db.close()}});
test('D1 scoped research cards and Q03 merge gate',async()=>{const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'research-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents:'export default {fetch(){return new Response("ok")}}'}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});try{await scenario(new D1DatabaseAdapter(await mf.getD1Database('DB') as unknown as D1Binding))}finally{await mf.dispose()}});
