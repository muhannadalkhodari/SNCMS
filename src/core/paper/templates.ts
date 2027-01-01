import QRCode from 'qrcode';
import type {RobotSlot,RoundKind} from '../robotics/cleanup.ts';
import type {RobotCategory} from '../robotics/animals.ts';
export const TEMPLATE='SNC-PAPER-1';
export const A4={width:210,height:297} as const;
export const FIDUCIALS=[{x:8,y:8},{x:202,y:8},{x:202,y:289},{x:8,y:289}] as const;
export interface Bubble{x:number;y:number;value:string}
export interface Group{key:string;label:string;choices:Bubble[];required:boolean}
export interface Written{key:string;label:string;x:number;y:number;width:number;height:number}
export interface PageSpec{kind:'CLEANUP'|'ANIMALS'|'TEAM_A'|'TEAM_B'|'TEAM_SOLO';groups:Group[];written:Written[];note:string}
type Draw={pieceCode:string;kind:string;positionCode:string};
const group=(key:string,label:string,y:number,choices:string[],x=78):Group=>({key,label,required:true,choices:choices.map((value,i)=>({value,x:x+i*16,y}))});
const written=(key:string,label:string,x:number,y:number,width:number,height=8):Written=>({key,label,x,y,width,height});
const yn=['Y','N','NA'];
export function layoutPages(category:RobotCategory,kind:RoundKind,role:'SINGLE'|'A'|'B',draw:Draw[]):PageSpec[]{
 const slots:RobotSlot[]=kind==='SKILLS'||kind==='TIE_BREAK'?['SOLO']:['A','B'],own=role==='SINGLE'?slots:[role] as RobotSlot[];
 if(role!=='SINGLE'&&slots[0]==='SOLO')throw Error('PAPER_ROLE');
 const cleanup:PageSpec={kind:'CLEANUP',groups:[],written:[],note:'حدد مالك كل قطعة، نعم/لا/غير منطبق. اكتب الزمن بالميلي ثانية؛ لا تخمّن. اترك صف القطعة غير المسلّمة بعلامة NONE وNA.'};
 for(const [i,p] of draw.filter(d=>d.kind!=='BROWN').entries()){const y=66+i*24;cleanup.groups.push(group('piece:'+p.pieceCode+':owner',p.positionCode+' · المالك',y,['NONE',...slots]),group('piece:'+p.pieceCode+':delivered','سُلّمت كاملة',y+8,yn),group('piece:'+p.pieceCode+':station','تحقق المحطة',y+16,yn));cleanup.written.push(written('piece:'+p.pieceCode+':time','زمن الترك',146,y-3,42,9))}
 cleanup.groups.push(group('waste','النفايات عند أول حيوان',218,['NA','0','1','2','3']),group('brown','حالة مكعب القمة',231,['NA','Y','N']));cleanup.written.push(written('firstAnimal','زمن أول إتاحة أو NA',18,243,84,11),written('prevention','مالك/زمن/تسليم/محطة لمكعب القمة (أو NA)',108,243,82,12));
 const animals:PageSpec={kind:'ANIMALS',groups:[group('animalRowsComplete','هل اكتمل وصف جميع الحيوانات؟',248,['Y','N'])],written:[],note:'كل سطر: نوع AQUATIC/GREEN/DESERT؛ الموقع SEA/FOREST/DESERT/RIVER/ISLAND/SUMMIT/OUTSIDE؛ الحالة TARGET_OVERLAP/INSIDE_NO_OVERLAP/ZERO؛ العدد. اكتب NONE إن لم توجد مشاهدات.'};
 for(let i=0;i<17;i++){const y=58+i*10.5;animals.written.push(written('animal:'+i,'نوع / موقع / حالة / عدد',18,y,172,8))}
 const teams=own.map(slot=>{const p:PageSpec={kind:'TEAM_'+slot as PageSpec['kind'],groups:[group('return','العودة',57,['NONE','PARTIAL','FULL']),group('leftAfterReset','غادر ثم عاد بعد آخر استعادة',70,['NA','Y','N']),group('eventRowsComplete','اكتمل نقل كل الوقائع؟',248,['Y','N'])],written:[],note:'كل سطر: WATER (بدء، نهاية أو NA) / CROSS (اكتمال، خارج الجسر، القاعدة كاملة) / RESET (الزمن، مصرح) / COLLISION (الزمن، متعمد، NONE/WARNING/STOP). اكتب NONE إن لا وقائع؛ أي صفحة إضافية تراجع يدوياً.'};for(let i=0;i<15;i++)p.written.push(written('event:'+i,'نوع / الزمن / القيم',18,82+i*10.5,172,8));return p});
 return [cleanup,animals,...teams];
}
export type PrintPage={id:string;pageNo:number;total:number;layout:PageSpec;qr:string;role:string;printRevision:number;attemptCode:string};
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const style='@page{size:A4 portrait;margin:0}*{box-sizing:border-box}body{margin:0;color:#111;background:#fff;font-family:Arial,"Noto Sans Arabic",sans-serif}.paper{width:210mm;height:297mm;position:relative;break-after:page;overflow:hidden}.paper:last-child{break-after:auto}.at{position:absolute}.mark{width:4mm;height:4mm;background:black;transform:translate(-50%,-50%)}.bubble{width:4.5mm;height:4.5mm;border:0.45mm solid #000;border-radius:50%;transform:translate(-50%,-50%)}.box{border:.3mm solid #000;font-size:8pt;padding:1mm}.header{top:13mm;left:16mm;right:67mm;line-height:1.2;text-align:right}.title{font-size:16pt;font-weight:bold}.note{left:16mm;right:16mm;top:42mm;font-size:8pt;line-height:1.2;text-align:right}.qr{top:12mm;right:13mm;width:44mm;height:30mm}.qr svg{width:100%;height:100%}.footer{left:18mm;right:18mm;bottom:12mm;font-size:8pt;text-align:center}.label{font-size:8pt;line-height:1.1;text-align:right}.choice{font-size:6.5pt;text-align:center;transform:translateX(-50%)}';
export async function printHtml(pages:readonly PrintPage[]){
 const content=[];for(const p of pages){const qr=await QRCode.toString(p.qr,{type:'svg',errorCorrectionLevel:'M',margin:2});
 const marks=FIDUCIALS.map(m=>'<div class="at mark" style="left:'+m.x+'mm;top:'+m.y+'mm"></div>').join('');
 const fields=p.layout.groups.map(g=>'<div class="at label" style="left:16mm;top:'+(g.choices[0]!.y-2.5)+'mm;width:56mm">'+escape(g.label)+'</div>'+g.choices.map(c=>'<span class="at bubble" style="left:'+c.x+'mm;top:'+c.y+'mm"></span><span class="at choice" style="left:'+c.x+'mm;top:'+(c.y+2.9)+'mm">'+escape(c.value)+'</span>').join('')).join('');
 const boxes=p.layout.written.map(b=>'<div class="at box" style="left:'+b.x+'mm;top:'+b.y+'mm;width:'+b.width+'mm;height:'+b.height+'mm">'+escape(b.label)+'</div>').join('');
 content.push('<section class="paper" dir="rtl">'+marks+'<div class="at header"><div class="title">بطاقة تحكيم ورقية · '+escape(p.layout.kind)+'</div><div>SNCMS · '+TEMPLATE+' · المحاولة '+escape(p.attemptCode)+'</div><div>الحكم '+escape(p.role)+' · طبعة '+p.printRevision+' · الصفحة '+p.pageNo+'/'+p.total+'</div></div><div class="at qr">'+qr+'</div><p class="at note">'+escape(p.layout.note)+'</p>'+fields+boxes+'<div class="at footer">معرف الورقة <bdi>'+escape(p.id)+'</bdi> · لا اعتماد بعد المسح؛ مراجعة مزدوجة إلزامية.</div></section>')}
 return '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>SNCMS · بطاقات ورقية</title><style>'+style+'</style><body>'+content.join('')+'</body></html>';
}
