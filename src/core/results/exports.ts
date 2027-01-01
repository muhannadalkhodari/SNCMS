import {sha256} from '../auth/crypto.ts';
import {publicProjection,type PublicProjection} from './publication.ts';
export interface ExportRelease{revision:number;updatedAt:string;projection:PublicProjection;syntheticOnly:true}
type Cell=string|number|null;
type Sheet={name:string;rows:Cell[][]};
export async function exportSheets(release:ExportRelease,seasonId:string,categoryId:string){
 if(release.syntheticOnly!==true||!Number.isSafeInteger(release.revision)||release.revision<1||!Number.isFinite(Date.parse(release.updatedAt))||!/^[-A-Za-z0-9_]{1,80}$/.test(seasonId)||!/^[-A-Za-z0-9_]{1,80}$/.test(categoryId))throw Error('EXPORT_SCOPE');
 const p=publicProjection(release.projection),digest=await sha256(JSON.stringify(p)),metadata:Sheet={name:'بيانات الإصدار',rows:[['المعرف','القيمة'],['الموسم',seasonId],['الفئة',categoryId],['الإصدار',release.revision],['آخر تحديث UTC',release.updatedAt],['SHA-256',digest],['نوع النسخة','اصطناعية غير رسمية']]};
 const sheets:Sheet[]=[metadata,{name:'النتائج',rows:[['معرف الفريق','الفريق','الروبوتيك','البحث','التواصل','العام','ترتيب العام','ترتيب الروبوتيك','ترتيب البحث','ترتيب التواصل','الإكمال'],...p.teams.map(t=>[t.teamCode,t.teamName,t.robotics,t.research,t.social,t.overall,t.ranks.OVERALL??null,t.ranks.ROBOTICS??null,t.ranks.RESEARCH??null,t.ranks.SOCIAL??null,t.complete?'نعم':'لا'])]},{name:'الجوائز',rows:[['المسابقة','المركز','معرف الفريق','الفريق'],...p.awards.map(t=>[t.track,t.place,t.teamCode,t.teamName])]},{name:'التأهل',rows:[['السبب','معرف الفريق','الفريق'],...p.camp.map(t=>[t.basis,t.teamCode,t.teamName])]}];
 return {sheets,digest};
}
const enc=new TextEncoder();
const csvEscape=(v:Cell)=>{let s=v===null?'':String(v);if(typeof v==='string'&&/^[\s\u0000-\u001f]*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'};
export async function exportCsv(release:ExportRelease,seasonId:string,categoryId:string){
 const {sheets}=await exportSheets(release,seasonId,categoryId);
 return enc.encode('\uFEFF'+sheets.flatMap(s=>s.rows.map(row=>[s.name,...row].map(csvEscape).join(','))).join('\r\n')+'\r\n');
}
const xml=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
const col=(i:number)=>String.fromCharCode(65+i);
const workbookXml=(sheets:Sheet[])=>'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'+sheets.map((s,i)=>'<sheet name="'+xml(s.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets></workbook>';
function sheetXml(rows:Cell[][]){
 return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" rightToLeft="1"/></sheetViews><sheetData>'+rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map((v,j)=>{const ref=col(j)+(i+1);return v===null?'':typeof v==='number'?'<c r="'+ref+'"><v>'+v+'</v></c>':'<c r="'+ref+'" t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>'}).join('')+'</row>').join('')+'</sheetData></worksheet>';
}
const CRC_TABLE=Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0});
function crc32(bytes:Uint8Array){let c=0xffffffff;for(const byte of bytes)c=CRC_TABLE[(c^byte)&255]!^(c>>>8);return (c^0xffffffff)>>>0}
function concat(parts:Uint8Array[]){const out=new Uint8Array(parts.reduce((n,b)=>n+b.length,0));let i=0;for(const b of parts){out.set(b,i);i+=b.length}return out}
function zip(files:Record<string,string>){
 const local:Uint8Array[]=[],central:Uint8Array[]=[];let offset=0;
 for(const [name,data] of Object.entries(files)){const n=enc.encode(name),b=enc.encode(data),crc=crc32(b),h=new Uint8Array(30),v=new DataView(h.buffer);v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint32(14,crc,true);v.setUint32(18,b.length,true);v.setUint32(22,b.length,true);v.setUint16(26,n.length,true);local.push(h,n,b);
  const c=new Uint8Array(46),d=new DataView(c.buffer);d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint32(16,crc,true);d.setUint32(20,b.length,true);d.setUint32(24,b.length,true);d.setUint16(28,n.length,true);d.setUint32(42,offset,true);central.push(c,n);offset+=h.length+n.length+b.length;
 }const center=concat(central),e=new Uint8Array(22),v=new DataView(e.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,Object.keys(files).length,true);v.setUint16(10,Object.keys(files).length,true);v.setUint32(12,center.length,true);v.setUint32(16,offset,true);return concat([...local,center,e]);
}
export async function exportXlsx(release:ExportRelease,seasonId:string,categoryId:string){
 const {sheets}=await exportSheets(release,seasonId,categoryId),files:Record<string,string>={
 '[Content_Types].xml':'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+sheets.map((_,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')+'</Types>',
 '_rels/.rels':'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
 'xl/workbook.xml':workbookXml(sheets),
 'xl/_rels/workbook.xml.rels':'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+sheets.map((_,i)=>'<Relationship Id="rId'+(i+1)+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>').join('')+'</Relationships>'
 };sheets.forEach((s,i)=>{files['xl/worksheets/sheet'+(i+1)+'.xml']=sheetXml(s.rows)});return zip(files);
}
/** Re-import is a non-mutating integrity check against an approved release, never an ingestion path for marks. */
export async function verifyExport(bytes:Uint8Array,format:'csv'|'xlsx',release:ExportRelease,seasonId:string,categoryId:string){
 const expected=await (format==='csv'?exportCsv:exportXlsx)(release,seasonId,categoryId);return bytes.length===expected.length&&bytes.every((b,i)=>b===expected[i]);
}
