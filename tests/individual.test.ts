import {test} from 'node:test';import assert from 'node:assert/strict';
import {scoreIndividual,type TeamFacts,type PreventionObservation} from '../src/core/robotics/individual.ts';
const base:TeamFacts={slot:'A',return:'FULL',leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]};
test('G05, G06, G07 and G08 individual credits and incidents',()=>{
 assert.equal(scoreIndividual('SCHOOL','NORMAL',base,null).returnPoints,10);
 assert.equal(scoreIndividual('SCHOOL','NORMAL',{...base,return:'PARTIAL'},null).returnPoints,4);
 const f:TeamFacts={...base,waterEvents:[{id:'w1',startedMs:1,endedMs:100},{id:'w2',startedMs:103,endedMs:200}],crossEvents:[{id:'x1',completedMs:210,outsideBridge:true,wholeBaseOppositeBank:true}],resetEvents:[{id:'r1',atMs:300,authorized:true}],leftAfterLastReset:false};
 const r=scoreIndividual('SCHOOL','NORMAL',f,null);assert.equal(r.penalties,10);assert.equal(r.violationCount,4);assert.equal(r.returnPoints,0);
 assert.equal(scoreIndividual('SCHOOL','NORMAL',{...f,leftAfterLastReset:true},null).returnPoints,10);
 assert.ok(scoreIndividual('SCHOOL','NORMAL',{...f,leftAfterLastReset:null},null).reviewReasons.includes('RETURN_AFTER_RESET_EVIDENCE_REQUIRED'));
 assert.throws(()=>scoreIndividual('SCHOOL','NORMAL',{...base,waterEvents:[{id:'w',startedMs:0,endedMs:10},{id:'z',startedMs:10,endedMs:20}]},null),/OVERLAP/);
 assert.throws(()=>scoreIndividual('SCHOOL','NORMAL',{...base,waterEvents:[{id:'same',startedMs:0,endedMs:10}],crossEvents:[{id:'same',completedMs:30,outsideBridge:true,wholeBaseOppositeBank:true}]},null),/DUPLICATE/);
});
test('M05 no invented point penalty, G13 independent owner only',()=>{
 const c:TeamFacts={...base,collisionEvents:[{id:'c0',atMs:10,intentional:false,action:'NONE'},{id:'c1',atMs:20,intentional:true,action:'WARNING'},{id:'c2',atMs:30,intentional:true,action:'STOP'}]};
 const r=scoreIndividual('UNI','NORMAL',c,null);assert.equal(r.penalties,0);assert.equal(r.stopped,true);assert.equal(r.violationCount,2);assert.deepEqual(r.reviewReasons,[]);
 const p:PreventionObservation={owner:'A',releasedAtMs:50,fullyDelivered:true,stationVerified:true};
 assert.equal(scoreIndividual('UNI','NORMAL',base,p).preventionPoints,20);
 assert.equal(scoreIndividual('UNI','NORMAL',{...base,slot:'B'},p).preventionPoints,0);
 assert.throws(()=>scoreIndividual('SCHOOL','NORMAL',base,p),/INVALID/);
 assert.equal(scoreIndividual('UNI','NORMAL',base,{...p,stationVerified:false}).preventionPoints,0);
});
