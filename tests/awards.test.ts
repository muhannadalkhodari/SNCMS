import {test} from 'node:test';import assert from 'node:assert/strict';import {allocateCategory,tracks,type Rankings,type RankEntry} from '../src/core/results/awards.ts';
const ranked=(ids:string[]):RankEntry[]=>ids.map((teamId,i)=>({teamId,rank:i+1,eligible:true,unresolved:false,reason:null}));
const orders=():Rankings=>({OVERALL:ranked(['A','B','C','D','E','F','G']),ROBOTICS:ranked(['B','A','D','E','C','F','G']),RESEARCH:ranked(['C','D','E','A','B','G','F']),SOCIAL:ranked(['D','E','F','C','A','B','G'])});
test('awards independent per track; six distinct merit seats per category; optional excellence seventh',()=>{
 for(const cat of ['SCHOOL','UNI'] as const){const rows=orders(),r=allocateCategory(cat,rows,['A','B','C','D','E','F','G']);assert.equal(r.status,'READY');assert.equal(r.awards.length,12);assert.deepEqual(r.seats.map(x=>x.teamId),['A','B','C','D','E','F']);assert.deepEqual(r.seats.map(x=>x.basis),['OVERALL','OVERALL','OVERALL','ROBOTICS','RESEARCH','SOCIAL']);
 assert.equal(allocateCategory(cat,rows,['A','B','C','D','E','F','G'],{excellenceTeamId:'G',decisionRef:'demo_decision',reasonCode:'COMMITTEE_EXCELLENCE'}).seats.length,7);
 assert.throws(()=>allocateCategory(cat,rows,['A','B','C','D','E','F','G'],{excellenceTeamId:'A',decisionRef:'demo_decision',reasonCode:'COMMITTEE_EXCELLENCE'}),/ELIGIBILITY/);}
});
test('unresolved eligible tie blocks affected seats, shortage no invented or duplicate team',()=>{
 const rows=orders();rows.ROBOTICS[2]={...rows.ROBOTICS[2]!,rank:null,unresolved:true,reason:'MISSING_FOURTH_TIE'};
 const r=allocateCategory('SCHOOL',rows,['A','B','C','D','E','F','G']);assert.equal(r.status,'REVIEW_REQUIRED');assert.equal(r.seats.length,3);assert.ok(r.review.includes('ROBOTICS_CAMP_TIE'));
 const short=Object.fromEntries(tracks.map(t=>[t,ranked(['A','B','C','D'])])) as Rankings;const s=allocateCategory('UNI',short,['A','B','C','D']);assert.equal(s.status,'REVIEW_REQUIRED');assert.equal(new Set(s.seats.map(x=>x.teamId)).size,4);assert.ok(s.review.includes('CAMP_SHORTAGE'));
 assert.throws(()=>allocateCategory('UNI',short,['A','B','C','D'],{excellenceTeamId:'D',reasonCode:'EXCELLENCE',decisionRef:'demo'}),/EXCELLENCE_NOT_BASE/);
});
