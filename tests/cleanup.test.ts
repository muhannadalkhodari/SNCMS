import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scoreCleanup,type CleanupObservation,type DrawCleanupPiece} from '../src/core/robotics/cleanup.ts';
const draw:DrawCleanupPiece[]=Array.from({length:6},(_,i)=>({pieceCode:'P'+i,kind:i<3?'FIRE':'WASTE'}));
const all=(last:number):CleanupObservation[]=>draw.map((p,i)=>({pieceCode:p.pieceCode,owner:i%2?'B':'A',releasedAtMs:i===5?last:10_000+i,fullyDelivered:true,stationVerified:true}));
test('cleanup scores each piece once, 30.000 boundary, independent early waste penalty',()=>{
 const r=scoreCleanup(draw,{pieces:all(30_000),firstAnimalReleaseMs:20_000,wasteAtRelease:1},'NORMAL');
 assert.deepEqual(r.points,{A:6,B:6,SOLO:0});assert.equal(r.fastBonus,25);assert.equal(r.wastePenalty,3);assert.deepEqual(r.reviewReasons,[]);
 assert.equal(scoreCleanup(draw,{pieces:all(30_001),firstAnimalReleaseMs:20_000,wasteAtRelease:1},'NORMAL').fastBonus,0);
 const unverified=all(30_000);unverified[5]={...unverified[5]!,stationVerified:false};
 assert.equal(scoreCleanup(draw,{pieces:unverified,firstAnimalReleaseMs:20_000,wasteAtRelease:1},'NORMAL').fastBonus,0);
 assert.throws(()=>scoreCleanup(draw,{pieces:[all(30_000)[0]!,all(30_000)[0]!],firstAnimalReleaseMs:null,wasteAtRelease:null},'NORMAL'),/DUPLICATE/);
 assert.throws(()=>scoreCleanup(draw,{pieces:[{...all(30_000)[0]!,releasedAtMs:150_001}],firstAnimalReleaseMs:null,wasteAtRelease:null},'NORMAL'),/INVALID/);
});
test('no distribution before 3 fires; conflicting or absent snapshot requires review, no invented penalty',()=>{
 const r=scoreCleanup(draw,{pieces:all(30_000),firstAnimalReleaseMs:10_000,wasteAtRelease:3},'NORMAL');
 assert.ok(r.reviewReasons.includes('FIRE_NOT_CLEARED_AT_RELEASE'));
 assert.ok(scoreCleanup(draw,{pieces:all(30_000),firstAnimalReleaseMs:20_000,wasteAtRelease:0},'NORMAL').reviewReasons.includes('WASTE_SNAPSHOT_CONFLICT'));
 const absent=scoreCleanup(draw,{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},'NORMAL');assert.equal(absent.wastePenalty,0);assert.equal(absent.animalReleaseAllowed,false);
 const solo=all(60_000).map(p=>({...p,owner:'SOLO' as const}));assert.equal(scoreCleanup(draw,{pieces:solo,firstAnimalReleaseMs:null,wasteAtRelease:null},'SKILLS').fastBonus,25);
 assert.throws(()=>scoreCleanup([...draw.slice(0,5),{pieceCode:'M1',kind:'BROWN' as never}],{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},'NORMAL'),/DRAW_INVALID/);
});
