import {layoutPages,type PageSpec} from '../src/core/paper/templates.ts';
import {scanPaper} from '../src/core/paper/scanner.ts';
import {rasterPaper} from '../tests/fixtures/paper-raster.ts';
import {parseCard} from '../src/core/robotics/card-payload.ts';
import {scoreRound} from '../src/core/robotics/scoring.ts';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const count=200,draw=[...['F1','F2','F3'].map(p=>({pieceCode:p,kind:'FIRE' as const,positionCode:p})),...['S1','R1','R2'].map(p=>({pieceCode:p,kind:'WASTE' as const,positionCode:p}))],start=Date.now();
const totals={cards:0,pages:0,cleanPages:0,marksReadCorrect:0,cleanMarks:0,corruptedCards:0,detectedCorruptions:0,reviewedScoresEqual:0,acceptedByScanner:0};
const faults:Record<string,number>={double:0,blank:0,faint:0,calibration:0,qr:0};
const values=['NONE','PARTIAL','FULL'] as const;
function expected(layout:PageSpec,index:number){return Object.fromEntries(layout.groups.map(g=>[g.key,[g.key==='return'?values[index%3]!:g.key==='brown'?'N':g.key.endsWith('Complete')?'Y':g.choices[0]!.value]]))}
for(let i=0;i<count;i++){
 const category=i%2===0?'SCHOOL':'UNI',role=i%4===0||i%4===1?'SINGLE':i%4===2?'A':'B',pages=layoutPages(category,'NORMAL',role,draw);
 const fault=i<160?null:Object.keys(faults)[Math.floor((i-160)/8)]!,faultPage=i%pages.length,observedReturns:Record<string,string>={};
 if(fault)totals.corruptedCards++;
 for(const [j,layout] of pages.entries()){
  const qr='SNC1:00000000-0000-0000-0000-'+String(i*10+j+1).padStart(12,'0')+':'+(i.toString(16).padStart(2,'0')).repeat(32),marks=expected(layout,i),truth=structuredClone(marks),key=layout.groups[0]!.key;
  const corrupt=fault!==null&&j===faultPage;if(corrupt&&(fault==='double'||fault==='blank'||fault==='faint'))marks[key]=fault==='double'?[layout.groups[0]!.choices[0]!.value,layout.groups[0]!.choices[1]!.value]:[];
  const image=rasterPaper(layout,qr,marks,{scale:5,...(corrupt&&fault==='calibration'?{skipCorner:true}:{}),...(corrupt&&fault==='faint'?{partial:key}:{}),skew:i%7===0?.005:0});
  totals.pages++;let detected=false;
  try{const result=await scanPaper(image,layout,corrupt&&fault==='qr'?qr.slice(0,-1)+(qr.endsWith('a')?'b':'a'):qr);assert.equal(result.status,'REVIEW_REQUIRED');if(!corrupt){totals.cleanPages++;for(const r of result.reads){totals.cleanMarks++;if(r.state==='READ'&&r.value===truth[r.key]![0])totals.marksReadCorrect++;else throw Error('CLEAN_MARK_MISMATCH:'+i+':'+j+':'+r.key)}}
   else detected=result.reads.some(r=>r.state!=='READ');const ret=result.reads.find(r=>r.key==='return');if(ret?.state==='READ'&&!corrupt)observedReturns[layout.kind]=ret.value!;
  }catch(e){if(!corrupt)throw e;if(fault==='calibration'&&String(e).includes('CALIBRATION')||fault==='qr'&&String(e).includes('WRONG_PAGE'))detected=true;else throw e;}
  if(corrupt){assert.ok(detected,'fault not detected: '+fault+':'+i);totals.detectedCorruptions++;faults[fault!]++}
 }
 const ret=values[i%3]!;
 const facts=(slot:'A'|'B',value:string)=>({slot,return:value,leftAfterLastReset:null,waterEvents:[],crossEvents:[],resetEvents:[],collisionEvents:[]});
 const shared={cleanup:{pieces:[],firstAnimalReleaseMs:null,wasteAtRelease:null},animals:{observations:[],brownOnSummit:false},prevention:null};
 const digital=parseCard({shared,teams:[facts('A',ret),facts('B',ret)]});
 // Synthetic oracle simulates manual comparison for handwriting and flagged marks. Actual reviewers must be tested at G3.
 const reviewed=parseCard({shared:structuredClone(shared),teams:[facts('A',observedReturns.TEAM_A??ret),facts('B',observedReturns.TEAM_B??ret)]});
 assert.deepEqual(reviewed,digital);assert.deepEqual(scoreRound(category,'NORMAL',draw,digital.shared,digital.teams),scoreRound(category,'NORMAL',draw,reviewed.shared,reviewed.teams));totals.reviewedScoresEqual++;totals.cards++;
 if((i+1)%25===0)console.log('cards processed',i+1);
}
const report={...totals,faults,elapsedMs:Date.now()-start,method:'synthetic 200 judge packets, QR/OMR raster all pages, scripted manual-review oracle; no real scanner/printed paper/human acceptance'};
assert.equal(report.cards,count);assert.equal(report.detectedCorruptions,40);assert.equal(report.marksReadCorrect,report.cleanMarks);assert.equal(report.reviewedScoresEqual,count);
const out=process.argv[2]??'/tmp/sncms-paper-benchmark.json';writeFileSync(out,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
