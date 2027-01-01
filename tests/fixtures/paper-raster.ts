import QRCode from 'qrcode';
import {FIDUCIALS,type PageSpec} from '../../src/core/paper/templates.ts';
import type {Raster} from '../../src/core/paper/scanner.ts';
/** Synthetic printer/scanner fixture: exact physical coordinates, optional mild affine skew/noise. */
export function rasterPaper(layout:PageSpec,qr:string,marks:Record<string,string[]>,opts:{scale?:number;skipCorner?:boolean;skew?:number;partial?:string}={}):Raster{
 const scale=opts.scale??6,width=Math.round(210*scale),height=Math.round(297*scale),rgba=new Uint8ClampedArray(width*height*4);rgba.fill(255);
 const pixel=(x:number,y:number,d=0)=>{x=Math.round(x+(opts.skew??0)*y);y=Math.round(y);if(x<0||y<0||x>=width||y>=height)return;const i=(y*width+x)*4;rgba[i]=rgba[i+1]=rgba[i+2]=d};
 const square=(x:number,y:number,size:number)=>{for(let yy=Math.round(y*scale);yy<Math.round((y+size)*scale);yy++)for(let xx=Math.round(x*scale);xx<Math.round((x+size)*scale);xx++)pixel(xx,yy)};
 for(const [i,f] of FIDUCIALS.entries())if(!(opts.skipCorner&&i===0))square(f.x-2,f.y-2,4);
 const matrix=QRCode.create(qr,{errorCorrectionLevel:'M'}).modules,n=matrix.size,unit=Math.floor(40*scale/(n+8))/scale;
 for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(matrix.get(y,x))square(150+(x+4)*unit,12+(y+4)*unit,unit);
 for(const g of layout.groups)for(const c of g.choices){const filled=(marks[g.key]??[]).includes(c.value),rad=2.25*scale;for(let y=Math.floor(c.y*scale-rad);y<=Math.ceil(c.y*scale+rad);y++)for(let x=Math.floor(c.x*scale-rad);x<=Math.ceil(c.x*scale+rad);x++){const distance=Math.hypot(x-c.x*scale,y-c.y*scale);if(distance<=rad&&(distance>=rad-.6*scale||filled&&distance<=1.8*scale||opts.partial===g.key&&c.value===g.choices[0]!.value&&distance<=1.3*scale&&x<c.x*scale))pixel(x,y)}}
 return {width,height,rgba};
}
