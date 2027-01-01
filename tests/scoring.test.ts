import {test} from 'node:test';import assert from 'node:assert/strict';
import {scoreRound,type SharedFacts} from '../src/core/robotics/scoring.ts';
import {rankRobotics,roboticsMetrics,compareSoloTieBreak,type RankingInput} from '../src/core/robotics/ranking.ts';
import type {AnimalCount} from '../src/core/robotics/animals.ts';
import type {DrawCleanupPiece,CleanupObservation} from '../src/core/robotics/cleanup.ts';
import type {TeamFacts} from '../src/core/robotics/individual.ts';
const draw:DrawCleanupPiece[]=Array.from({length:6},(_,i)=>({pieceCode:'P'+i,kind:i<3?'FIRE':'WASTE'}));
const pieces=(last:number,count=6):CleanupObservation[]=>draw.slice(0,count).map((p,i)=>({pieceCode:p.pieceCode,owner:i%2===0?'A':'B',releasedAtMs:i===5?last:10_000+i,fullyDelivered:true,stationVerified:true}));
const summit:AnimalCount[]=[{type:'AQUATIC',location:'SEA',placement:'TARGET_OVERLAP',count:1},{type:'AQUATIC',location:'RIVER',placement:'TARGET_OVERLAP',count:1},{type:'DESERT',location:'DESERT',placement:'TARGET_OVERLAP',count:1},{type:'GREEN',location:'ISLAND',placement:'TARGET_OVERLAP',count:1},{type:'GREEN',location:'SUMMIT',placement:'TARGET_OVERLAP',count:1}];
const base=(slot:'A'|'B'):TeamFacts=>({slot,return:slot==='A'?'FULL':'PARTIAL',leftAfterLastReset:null,waterEvents:slot==='B'?[{id:'w',startedMs:20,endedMs:30}]:[],crossEvents:[],resetEvents:[],collisionEvents:[]});
const facts=(observations:AnimalCount[],p:CleanupObservation[],release:number,waste:number,prevention:SharedFacts['prevention']=null):SharedFacts=>({cleanup:{pieces:p,firstAnimalReleaseMs:release,wasteAtRelease:waste},animals:{observations,brownOnSummit:false},prevention});
const result=(cat:'SCHOOL'|'UNI',s:SharedFacts,teams:TeamFacts[])=>scoreRound(cat,'NORMAL',draw,s,teams).breakdown.map(r=>r.score);
test('source examples derive 94/94, 124/104, 87/80, 29/20 and 66/59 from raw facts',()=>{
 const full=[base('A'),{...base('B'),return:'FULL' as const,waterEvents:[]}];
 assert.deepEqual(result('SCHOOL',facts(summit,pieces(30_000),31_000,0),full),[94,94]);
 assert.deepEqual(result('UNI',facts(summit,pieces(30_000),31_000,0,{owner:'A',releasedAtMs:50_000,fullyDelivered:true,stationVerified:true}),full),[124,104]);
 const five=summit.map((p,i)=>({...p,location:i===4?'FOREST':p.location,placement:i<3?'TARGET_OVERLAP':'INSIDE_NO_OVERLAP'})) as AnimalCount[];
 assert.deepEqual(result('SCHOOL',facts(five,pieces(30_000),31_000,0),[base('A'),base('B')]),[87,80]);
 const four=five.slice(0,4).map((p,i)=>({...p,placement:i<2?'TARGET_OVERLAP':'INSIDE_NO_OVERLAP'})) as AnimalCount[];
 assert.deepEqual(result('SCHOOL',facts(four,pieces(48_000,5),36_000,1),[base('A'),base('B')]),[29,20]);
 assert.deepEqual(result('SCHOOL',facts(summit,pieces(48_000),36_000,1),[base('A'),base('B')]),[66,59]);
});
test('clamp raw negative, gate contradictory raw facts, no arbitrary max clip',()=>{
 const wrong:AnimalCount[]=[{type:'GREEN',location:'SEA',placement:'TARGET_OVERLAP',count:4}];
 const r=scoreRound('SCHOOL','NORMAL',draw,facts(wrong,pieces(48_000),36_000,1),[{...base('A'),return:'NONE'},{...base('B'),return:'NONE'}]);assert.deepEqual(r.breakdown.map(x=>x.score),[0,0]);
 const bad=scoreRound('SCHOOL','NORMAL',draw,facts(summit,pieces(48_000),36_000,0),[base('A'),base('B')]);assert.equal(bad.status,'REVIEW_REQUIRED');assert.ok(bad.breakdown.every(x=>x.score===null));
});
const t=(teamId:string,values:(number|null)[],v=0):RankingInput=>({teamId,engineeringOnTime:true,results:values.map(x=>x===null?{state:'MISSED'}:{state:'PLAYED',score:x,violations:v})});
test('best three exact normalization, tie stages and missing fourth gate',()=>{
 assert.deepEqual(roboticsMetrics('SCHOOL',t('s',[160,150,140,110])).normalized,{numerator:45000,denominator:600});
 assert.deepEqual(roboticsMetrics('UNI',t('u',[220,200,180,120])).normalized,{numerator:60000,denominator:750});
 const ranked=rankRobotics('SCHOOL',[t('b',[80,60,50,15]),t('a',[80,60,50,20])]);assert.equal(ranked[0]?.teamId,'a');assert.equal(ranked[0]?.rank,1);
 const missing=rankRobotics('SCHOOL',[t('a',[80,60,50,null]),t('b',[80,60,50,20])]);assert.ok(missing.every(x=>x.status==='REVIEW_REQUIRED'&&x.reason==='MISSING_FOURTH_TIE'));
 const tie=rankRobotics('SCHOOL',[t('a',[80,60,50,20]),t('b',[80,60,50,20])]);assert.ok(tie.every(x=>x.reason==='TIE_BREAK_REQUIRED'));
 assert.equal(compareSoloTieBreak(20,20),'REPEAT_SHARED_DRAW');
 assert.equal(rankRobotics('SCHOOL',[t('a',[5,6,null,null])])[0]?.status,'INCOMPLETE');
});
