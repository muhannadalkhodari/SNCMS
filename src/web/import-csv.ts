import type {Snapshot} from '../core/registration/form1.ts';
/** RFC 4180-style CSV with quoted commas, escaped quotes, LF/CRLF and BOM. Never interpret values as formulas. */
export function csvSnapshot(text:string):Snapshot{
 const rows:string[][]=[];let row:string[]=[],field='',quoted=false,afterQuote=false;
 const endField=()=>{row.push(field);field='';afterQuote=false};
 const endRow=()=>{endField();rows.push(row);row=[]};
 const source=text.replace(/^\uFEFF/,'');
 for(let i=0;i<source.length;i++){const ch=source[i]!;
  if(quoted){if(ch==='"'){if(source[i+1]==='"'){field+='"';i++}else{quoted=false;afterQuote=true}}else field+=ch;continue}
  if(afterQuote&&ch!==','&&ch!=='\r'&&ch!=='\n')throw Error('CSV_INVALID');
  if(ch==='"'){if(field!==''||afterQuote)throw Error('CSV_INVALID');quoted=true}
  else if(ch===',')endField();else if(ch==='\r'||ch==='\n'){if(ch==='\r'&&source[i+1]==='\n')i++;endRow()}else field+=ch;
 }
 if(quoted)throw Error('CSV_INVALID');
 if(field||row.length||afterQuote)endRow();
 const headers=rows.shift();if(!headers||headers.length<2||rows.length>5000)throw Error('CSV_INVALID');
 return {headers,rows:rows.filter(r=>r.some(x=>x.trim())).map(values=>({values}))};
}
