import {test} from 'node:test';import assert from 'node:assert/strict';
import {weightedOverall,overallMetrics,rankOverall,rankResearch,type OverallInput} from '../src/core/results/overall.ts';
import {exact,decimal,display,fromExact} from '../src/core/evaluation/exact.ts';import type {Challenge,SocialChallengeResult} from '../src/core/evaluation/social-result.ts';
const e=(n:string)=>exact(decimal(n));
function team(id:string,points:number,research:string,social:string):OverallInput{
 const m=Number(research),score=(Number(social)/4).toString();return {teamId:id,robotics:{teamId:id,engineeringOnTime:true,results:[{state:'PLAYED',score:points,violations:0},{state:'PLAYED',score:points,violations:0},{state:'PLAYED',score:points,violations:0},{state:'PLAYED',score:points,violations:0}]},research:{teamId:id,report:e('30'),presentation:e('15'),discussion:e((m-45).toFixed(3)),reportOnTime:true,presentationOnTime:true,discussionAttended:true},social:{teamId:id,challenges:(['C1','C2','C3','C4'] as Challenge[]).map(challenge=>({challenge,status:'SCORED',completion:true,onTime:true,score:e(score),sourceRevisionId:'test',approvalId:'test',sourceAt:'2027-01-01T00:00:00Z',secondsLate:0,reason:null} satisfies SocialChallengeResult))},conduct:'ELIGIBLE'};
}
test('50/30/20 exact normalization for both categories and ranking before rounding',()=>{
 assert.equal(display(fromExact(weightedOverall(e('75'),e('90'),e('70')))),'78.50');
 assert.equal(display(fromExact(weightedOverall(e('80'),e('90'),e('70')))),'81.00');
 assert.equal(overallMetrics('SCHOOL',team('a',150,'90','70'),null).display,'78.50');
 assert.equal(overallMetrics('UNI',team('a',200,'90','70'),null).display,'81.00');
 const a=team('a',150,'90.001','70'),b=team('b',150,'90.002','70');const ranks=rankOverall('SCHOOL',[a,b],null);assert.equal(ranks[0]?.display,ranks[1]?.display);assert.equal(ranks[0]?.teamId,'b');
 const tie=team('b',150,'90.001','70');assert.equal(rankOverall('SCHOOL',[a,tie],null)[0]?.status,'REVIEW_REQUIRED');
 const c=team('c',152,'90','67.5');assert.equal(rankOverall('SCHOOL',[team('a',150,'90','70'),c],null)[0]?.teamId,'c'); // same total, higher robotics
});
test('completion, missing approvals, conduct and research discussion tie independent of points',()=>{
 const a=team('a',150,'90','70'),b=team('b',150,'90','70'),c=team('c',150,'90','70');b.robotics.engineeringOnTime=false;c.conduct='DISQUALIFIED';
 const r=rankOverall('SCHOOL',[a,b,c],null);assert.equal(r[0]?.teamId,'a');assert.equal(r[1]?.status,'INCOMPLETE');assert.equal(r[2]?.status,'DISQUALIFIED');
 b.research.discussion=null;assert.equal(rankOverall('SCHOOL',[b],null)[0]?.status,'REVIEW_REQUIRED');
 const d={...a.research,teamId:'d',report:e('29'),discussion:e('46')};assert.equal(rankResearch([a.research,d])[0]?.teamId,'d');
});
