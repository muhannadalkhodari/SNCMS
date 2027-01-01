import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localToUtc,classifyDeadline} from '../src/core/operations/deadlines.ts';
test('Damascus clock, verified source and social catch-up boundaries',()=>{
 const cutoff=localToUtc('2027-03-01T00:00:00','Asia/Damascus');assert.equal(cutoff,'2027-02-28T21:00:00.000Z');
 const catchup=localToUtc('2027-03-29T18:00:00','Asia/Damascus'),policy={kind:'SOCIAL_C1' as const,cutoffUtc:cutoff,catchupEndUtc:catchup,boundary:'EXCLUSIVE' as const};
 assert.equal(classifyDeadline('2027-02-28T20:59:59.999Z',true,policy).status,'ON_TIME');
 assert.equal(classifyDeadline(cutoff,true,policy).status,'LATE_24H');
 assert.equal(classifyDeadline('2027-03-01T20:59:59.999Z',true,policy).status,'LATE_24H');
 assert.equal(classifyDeadline('2027-03-01T21:00:00.000Z',true,policy).status,'RECOVERY_ZERO');
 assert.equal(classifyDeadline(catchup,true,policy).status,'MISSED');
 assert.equal(classifyDeadline(cutoff,false,policy).status,'REVIEW_REQUIRED');
 assert.equal(classifyDeadline(cutoff,true,{...policy,boundary:null}).status,'REVIEW_REQUIRED');
 assert.equal(classifyDeadline(cutoff,true,{...policy,kind:'SOCIAL_C3',cutoffUtc:null}).status,'REVIEW_REQUIRED');
 assert.equal(classifyDeadline('2027-03-02T21:00:00.000Z',true,{...policy,kind:'ENGINEERING'}).status,'REVIEW_REQUIRED');
 assert.throws(()=>localToUtc('2027-02-30T00:00:00','Asia/Damascus'));
});
