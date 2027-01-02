import {useEffect,useState} from 'react';
export type EvidenceFile={id:string;checksum:string;byte_size:number;created_at:string};
export async function productCall<T>(path:string,body?:unknown):Promise<T>{
 const r=await fetch('/api/v1/product'+path,{credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});if(!r.ok)throw Error(String(r.status));return r.json();
}
export function EvidencePicker({team,purpose,value,onChange,canUpload=true}:{team:string;purpose:'ROSTER'|'CONSENT'|'RECEIPT'|'DELIVERY'|'APPEAL'|'APPEAL_DECISION';value:string;onChange:(s:string)=>void;canUpload?:boolean}){
 const [files,setFiles]=useState<EvidenceFile[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function refresh(){try{setFiles((await productCall<{files:EvidenceFile[]}>('/evidence/'+encodeURIComponent(team)+'/'+purpose)).files)}catch{setError('تعذر تحميل الأدلة الخاصة.')}}
 useEffect(()=>{setFiles([]);setError('');void refresh()},[team,purpose]);
 async function upload(f:File){setBusy(true);setError('');try{if(f.size>256000||!f.name.toLowerCase().endsWith('.pdf'))throw Error();const r=await fetch('/api/v1/product/evidence/'+encodeURIComponent(team)+'/'+purpose,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/pdf'},body:f});if(!r.ok)throw Error();const v=await r.json() as {id:string};await refresh();onChange(v.id)}catch{setError('تعذر إرفاق الملف. اختر PDF اصطناعياً سليماً بحجم لا يتجاوز 256 كيلوبايت.') }finally{setBusy(false)}}
 return <div className="evidence-picker"><label>الدليل الخاص PDF<select value={value} onChange={e=>onChange(e.target.value)} disabled={busy}><option value="">اختر دليلاً</option>{files.map((f,i)=><option key={f.id} value={f.id}>ملف {i+1} · {new Date(f.created_at).toLocaleString('ar-SY')} · {Math.ceil(f.byte_size/1024)} KB</option>)}</select></label>{value&&<a className="secondary" href={'/api/v1/product/evidence/'+encodeURIComponent(value)} download>تنزيل الدليل للتحقق</a>}{canUpload&&<label>إرفاق PDF جديد (256 KB بحد أقصى في التجربة)<input type="file" accept="application/pdf,.pdf" disabled={busy} onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f);e.target.value=''}}/></label>}{busy&&<p role="status">جارٍ حفظ الدليل المشفر…</p>}{error&&<p className="error" role="alert">{error}</p>}</div>
}
