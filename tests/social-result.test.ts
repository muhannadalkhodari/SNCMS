import {test} from 'node:test';import assert from 'node:assert/strict';import {socialChallenge,rankSocial,type RevisionEvidence,type SocialChallengeResult} from '../src/core/evaluation/social-result.ts';import {exact,frac} from '../src/core/evaluation/exact.ts';
const cutoff='2027-02-28T21:00:00.000Z';
const evidence=(id:string,status:RevisionEvidence['deadlineStatus'],sourceAt:string):RevisionEvidence=>({id,number:1,sourceAt,deadlineStatus:status,accessibility:'VALID',timeProvenance:'PROVIDER_VERIFIED'});
const grade=(id:string,n:number)=>({submissionRevisionId:id,approvalId:'a'+id,score:exact(frac(BigInt(n)))});
test('late penalty independent of completion, exact 24h classification, C3/4 late missed, latest on-time version wins',()=>{
 const on=evidence('on','ON_TIME','2027-02-28T20:59:59.000Z'),late=evidence('late','LATE_24H','2027-03-01T20:59:59.000Z'),recovery=evidence('zero','RECOVERY_ZERO','2027-03-01T21:00:00.000Z');
 assert.deepEqual(socialChallenge('C1',[late],[grade('late',3)],cutoff,true).score,exact(frac(0n)));assert.equal(socialChallenge('C1',[late],[grade('late',3)],cutoff,true).completion,true);
 assert.deepEqual(socialChallenge('C2',[late],[grade('late',23)],cutoff,true).score,exact(frac(18n)));
 assert.equal(socialChallenge('C1',[recovery],[],cutoff,true).completion,true);assert.deepEqual(socialChallenge('C1',[recovery],[],cutoff,true).score,exact(frac(0n)));
 assert.equal(socialChallenge('C3',[late],[grade('late',25)],cutoff,true).completion,false);
 assert.equal(socialChallenge('C1',[on,late],[grade('on',20),grade('late',25)],cutoff,true).sourceRevisionId,'on');
 assert.equal(socialChallenge('C1',[on,late],[grade('late',25)],cutoff,true).reason,'EVALUATION_REVISION_REQUIRED');
 assert.equal(socialChallenge('C4',[],[],cutoff,false).status,'REVIEW_REQUIRED');
});
test('Q05 tie-break: within-deadline count, then approved late-day policy only, final committee tie',()=>{
 const make=(onTime:boolean,secondsLate:number)=>['C1','C2','C3','C4'].map((challenge,i)=>({challenge,status:'SCORED',completion:true,onTime:i===0?onTime:true,score:exact(frac(20n)),sourceRevisionId:'x'+i,approvalId:'y'+i,sourceAt:cutoff,secondsLate:i===0?secondsLate:0,reason:null} as SocialChallengeResult));
 const a={teamId:'A',challenges:make(false,60)},b={teamId:'B',challenges:make(false,86401)},c={teamId:'C',challenges:make(true,0)};
 assert.equal(rankSocial([a,b,c],null)[0]?.teamId,'C');
 assert.ok(rankSocial([a,b],null).every(x=>x.reason==='LATE_DAYS_POLICY_REQUIRED'));
 const rank=rankSocial([a,b],{method:'CEIL_24H',missing:'EXCLUDE',decisionRef:'synthetic-approval'});assert.equal(rank[0]?.teamId,'A');assert.equal(rank[0]?.rank,1);
 assert.ok(rankSocial([a,{...a,teamId:'D'}],{method:'CEIL_24H',missing:'EXCLUDE',decisionRef:'synthetic'}).every(x=>x.reason==='COMMITTEE_TIE_REQUIRED'));
});
