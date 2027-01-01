import jsQR from 'jsqr';
import {FIDUCIALS,type PageSpec} from './templates.ts';
import {hex} from '../auth/crypto.ts';
export interface Raster{width:number;height:number;rgba:Uint8ClampedArray}
type Point={x:number;y:number};
export interface MarkRead{key:string;value:string|null;state:'READ'|'BLANK'|'MULTIPLE'|'UNCERTAIN';ratios:{value:string;ink:number}[]}
function checked(img:Raster){if(!Number.isSafeInteger(img.width)||!Number.isSafeInteger(img.height)||img.width<500||img.height<600||img.width*img.height>24_000_000||img.rgba.length!==img.width*img.height*4)throw Error('SCAN_DIMENSION')}
const darkness=(img:Raster,x:number,y:number)=>{const i=(y*img.width+x)*4;return (img.rgba[i]!*.299+img.rgba[i+1]!*.587+img.rgba[i+2]!*.114)<100&&img.rgba[i+3]!>200};
export function decodePaperQr(img:Raster){checked(img);const qr=jsQR(img.rgba,img.width,img.height,{inversionAttempts:'dontInvert'});if(!qr||!/^SNC1:[a-f0-9-]{36}:[a-f0-9]{64}$/.test(qr.data))throw Error('SCAN_QR_REVIEW');return qr.data}
function corner(img:Raster,cx:number,cy:number){
 const {width:w,height:h}=img,rx=Math.round(w*.14),ry=Math.round(h*.14),left=cx===0?0:w-rx,top=cy===0?0:h-ry;
 const visited=new Uint8Array(rx*ry),candidates:{x:number;y:number;score:number}[]=[];
 const min=Math.min(w,h)*.010,max=Math.min(w,h)*.034;
 for(let yy=0;yy<ry;yy++)for(let xx=0;xx<rx;xx++){const start=yy*rx+xx;if(visited[start]||!darkness(img,left+xx,top+yy))continue;visited[start]=1;const stack=[start];let count=0,x0=xx,x1=xx,y0=yy,y1=yy;
  while(stack.length){const i=stack.pop()!,x=i%rx,y=Math.floor(i/rx);count++;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);for(const [nx,ny] of [[x-1,y],[x+1,y],[x,y-1],[x,y+1]]){if(nx!<0||ny!<0||nx!>=rx||ny!>=ry)continue;const k=ny!*rx+nx!;if(!visited[k]&&darkness(img,left+nx!,top+ny!)){visited[k]=1;stack.push(k)}}}
  const bw=x1-x0+1,bh=y1-y0+1;if(bw<min||bh<min||bw>max||bh>max||bw/bh<.7||bw/bh>1.43||count/(bw*bh)<.65)continue;
  const x=left+(x0+x1)/2,y=top+(y0+y1)/2,expectedX=cx===0?w*8/210:w*202/210,expectedY=cy===0?h*8/297:h*289/297;
  candidates.push({x,y,score:Math.hypot((x-expectedX)/w,(y-expectedY)/h)});
 }
 candidates.sort((a,b)=>a.score-b.score);const winner=candidates[0];if(!winner||winner.score>.09||candidates[1]&&candidates[1].score-winner.score<.008)throw Error('SCAN_CALIBRATION_REVIEW');return {x:winner.x,y:winner.y};
}
function solve(a:number[][],b:number[]){
 for(let i=0;i<b.length;i++){let j=i;for(let k=i+1;k<b.length;k++)if(Math.abs(a[k]![i]!)>Math.abs(a[j]![i]!))j=k;if(Math.abs(a[j]![i]!)<1e-9)throw Error('SCAN_CALIBRATION_REVIEW');[a[i],a[j]]=[a[j]!,a[i]!];[b[i],b[j]]=[b[j]!,b[i]!];const pivot=a[i]![i]!;for(let k=i;k<b.length;k++)a[i]![k]=a[i]![k]!/pivot;b[i]=b[i]!/pivot;for(let row=0;row<b.length;row++){if(row===i)continue;const q=a[row]![i]!;for(let k=i;k<b.length;k++)a[row]![k]=a[row]![k]!-q*a[i]![k]!;b[row]=b[row]!-q*b[i]!}}
 return b;
}
export function calibration(img:Raster){
 checked(img);const dst=[corner(img,0,0),corner(img,1,0),corner(img,1,1),corner(img,0,1)],a:number[][]=[],b:number[]=[];
 for(let i=0;i<4;i++){const {x,y}=FIDUCIALS[i]!,p=dst[i]!;a.push([x,y,1,0,0,0,-p.x*x,-p.x*y],[0,0,0,x,y,1,-p.y*x,-p.y*y]);b.push(p.x,p.y)}
 const h=solve(a,b);return (x:number,y:number):Point=>{const z=h[6]!*x+h[7]!*y+1;if(Math.abs(z)<1e-6)throw Error('SCAN_CALIBRATION_REVIEW');return {x:(h[0]!*x+h[1]!*y+h[2]!)/z,y:(h[3]!*x+h[4]!*y+h[5]!)/z}};
}
function ink(img:Raster,project:(x:number,y:number)=>Point,x:number,y:number){let dark=0,total=0;for(let dx=-1.3;dx<=1.3;dx+=.18)for(let dy=-1.3;dy<=1.3;dy+=.18){if(dx*dx+dy*dy>1.3*1.3)continue;const p=project(x+dx,y+dy),xx=Math.round(p.x),yy=Math.round(p.y);if(xx<0||yy<0||xx>=img.width||yy>=img.height)throw Error('SCAN_OUTSIDE_PAGE');total++;if(darkness(img,xx,yy))dark++}return Math.round(dark/total*1000)/1000}
export async function scanPaper(img:Raster,layout:PageSpec,expectedQr:string){
 const qr=decodePaperQr(img);if(qr!==expectedQr)throw Error('SCAN_QR_WRONG_PAGE');const project=calibration(img),reads:MarkRead[]=layout.groups.map(g=>{const ratios=g.choices.map(c=>({value:c.value,ink:ink(img,project,c.x,c.y)})),selected=ratios.filter(r=>r.ink>=.65),uncertain=ratios.filter(r=>r.ink>.15&&r.ink<.65);
  const state=selected.length>1?'MULTIPLE':uncertain.length?'UNCERTAIN':selected.length===1?'READ':'BLANK';return {key:g.key,value:state==='READ'?selected[0]!.value:null,state,ratios}});
 const size=new Uint8Array(8),v=new DataView(size.buffer);v.setUint32(0,img.width);v.setUint32(4,img.height);const data=new Uint8Array(size.length+img.rgba.length);data.set(size);data.set(img.rgba,size.length);
 const scanHash=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',data)));
 return {qr,scanHash,reads,writtenKeys:layout.written.map(b=>b.key),status:'REVIEW_REQUIRED' as const,reason:reads.some(r=>r.state!=='READ')?'OMR_AMBIGUITY':'MANUAL_FIELDS_REQUIRE_REVIEW'};
}
