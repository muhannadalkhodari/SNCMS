import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assessRoster,ageOn,type VerifiedEvidence,type Policy} from '../src/core/registration/eligibility.ts';
import type {RosterPayload} from '../src/core/registration/form2.ts';
const school:Policy={category:'SCHOOL',ageRefDate:'2027-03-21',minRoster:3,maxRoster:6};
const uni:Policy={...school,category:'UNI'};
const proof:VerifiedEvidence={residency:true,enrolled:true,supervisorAge18:true,supervisorAttendance:true};
function payload(d:string,grade:string,count=3):RosterPayload{return {submitted:'synthetic',initialName:'Test',finalName:null,categoryLabel:'Test',contactPhone:'0900000000',declaredCount:count,members:Array.from({length:count},(_,i)=>({name:'Test '+i,birthDateRaw:d,institution:'Synthetic',gradeRaw:grade})),supervisor:{name:'Synthetic',phone:'0900000001',role:'coach',ageConfirmation:'yes'},email:'test@example.invalid',consentRef:'synthetic'}}
test('age reference boundary, school and university categories, grade, counts and review',()=>{
  assert.equal(ageOn('2009-03-21','2027-03-21'),18);
  assert.equal(ageOn('2009-03-22','2027-03-21'),17);
  assert.equal(assessRoster(payload('2013-04-01','8'),school,proof).status,'ELIGIBLE'); // grade 8 allows 13
  assert.equal(assessRoster(payload('2008-03-22','12'),school,proof).status,'ELIGIBLE'); // still 18
  assert.equal(assessRoster(payload('2008-03-21','12'),school,proof).status,'INELIGIBLE');
  assert.equal(assessRoster(payload('2009-03-21','1'),uni,proof).status,'ELIGIBLE');
  assert.equal(assessRoster(payload('2009-03-22','1'),uni,proof).status,'INELIGIBLE');
  assert.equal(assessRoster(payload('1980-01-01','6'),uni,proof).status,'ELIGIBLE');
  assert.equal(assessRoster(payload('2010-01-01','7'),school,proof).status,'INELIGIBLE');
  assert.equal(assessRoster(payload('2010-01-01','٨',6),school,proof).status,'ELIGIBLE');
  assert.equal(assessRoster(payload('2010-01-01','8',2),school,proof).status,'INELIGIBLE');
  assert.equal(assessRoster(payload('2010-01-01','8',7),school,proof).status,'INELIGIBLE');
  assert.equal(assessRoster(payload('1/2/2010','8'),school,proof).status,'REVIEW_REQUIRED');
  assert.equal(assessRoster({...payload('2010-01-01','8'),supervisor:null},school,proof).status,'INELIGIBLE');
  assert.equal(assessRoster({...payload('2000-01-01','1'),supervisor:null},uni,proof).status,'ELIGIBLE');
  assert.equal(assessRoster(payload('2010-01-01','8'),school,{...proof,supervisorAge18:null}).status,'REVIEW_REQUIRED');
});
