import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scoreAnimals,type AnimalCount} from '../src/core/robotics/animals.ts';
const four:AnimalCount[]=[
 {type:'AQUATIC',location:'SEA',placement:'TARGET_OVERLAP',count:1},
 {type:'AQUATIC',location:'RIVER',placement:'TARGET_OVERLAP',count:1},
 {type:'DESERT',location:'DESERT',placement:'TARGET_OVERLAP',count:1},
 {type:'GREEN',location:'ISLAND',placement:'TARGET_OVERLAP',count:1},
 {type:'GREEN',location:'SUMMIT',placement:'TARGET_OVERLAP',count:1},
];
test('school and university summit, four ground targets and balanced areas',()=>{
 const s=scoreAnimals('SCHOOL',{observations:four,brownOnSummit:false});assert.equal(s.net,28);assert.equal(s.balance,25);assert.equal(s.correctCount,5);
 const u=scoreAnimals('UNI',{observations:four,brownOnSummit:false});assert.equal(u.net,38);assert.equal(u.balance,25);
 const blocked=scoreAnimals('UNI',{observations:four,brownOnSummit:true});assert.equal(blocked.net,24);assert.equal(blocked.balance,0);
 assert.ok(scoreAnimals('UNI',{observations:four,brownOnSummit:null}).reviewReasons.includes('SUMMIT_BROWN_STATE_REQUIRED'));
 const extra=four.map(p=>p.location==='SUMMIT'?{...p,count:2}:p);assert.equal(scoreAnimals('SCHOOL',{observations:extra,brownOnSummit:false}).net,28);
});
test('balance 0 target, half, above half, wrong and zero outcomes',()=>{
 const base=four.slice(0,4).concat({type:'GREEN',location:'FOREST',placement:'TARGET_OVERLAP',count:1});
 const none=base.map(p=>({...p,placement:'INSIDE_NO_OVERLAP' as const,count:2}));
 assert.equal(scoreAnimals('SCHOOL',{observations:none,brownOnSummit:false}).balance,5);
 const half=base.flatMap(p=>[p,{...p,placement:'INSIDE_NO_OVERLAP' as const}]);
 const h=scoreAnimals('SCHOOL',{observations:half,brownOnSummit:false});assert.equal(h.correctCount,10);assert.equal(h.targetCount,5);assert.equal(h.balance,15);
 const more=half.filter(p=>!(p.location==='SEA'&&p.placement==='INSIDE_NO_OVERLAP')).map(p=>p.location==='SEA'?{...p,count:2}:p);
 assert.equal(scoreAnimals('SCHOOL',{observations:more,brownOnSummit:false}).balance,25);
 const wrong=scoreAnimals('SCHOOL',{observations:[...base,{type:'GREEN',location:'SEA',placement:'TARGET_OVERLAP',count:1}],brownOnSummit:false});assert.equal(wrong.net,20);assert.equal(wrong.balance,0);
 const zero=scoreAnimals('SCHOOL',{observations:[...base,{type:'GREEN',location:'OUTSIDE',placement:'ZERO',count:1}],brownOnSummit:false});assert.equal(zero.net,25);assert.equal(zero.balance,25);
 assert.throws(()=>scoreAnimals('SCHOOL',{observations:[{type:'AQUATIC',location:'SEA',placement:'TARGET_OVERLAP',count:11}],brownOnSummit:false}),/INVENTORY/);
 assert.throws(()=>scoreAnimals('SCHOOL',{observations:[base[0]!,base[0]!],brownOnSummit:false}),/DUPLICATE/);
});
