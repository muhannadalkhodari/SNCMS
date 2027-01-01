import {useState,type FormEvent,type ChangeEvent} from 'react';
type Team={id:string;team_code:string;team_name:string;category:string;registration_status:string;roster_status:string;payment_status:string;expected_size:number;roster_submission_status:string|null;payment_revision:number;canRegister:boolean;canFinance:boolean};
type Summary={read:number;candidates:number;repeated:number;review:number;reasons:Record<string,number>;runId?:string};
type Run={id:string;source_kind:string;status:string;row_count:number;checkpoint:string|null;total_batches:number|null;committed_batches:number|null};
async function call<T>(path:string,body?:unknown):Promise<T>{
 const response=await fetch('/api/v1/registration'+path,{credentials:'same-origin',cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 if(!response.ok)throw Error(String(response.status));
 return response.json() as Promise<T>;
}
const stateNames:Record<string,string>={CANDIDATE:'طلب جديد',REVIEW:'قيد المراجعة',ACCEPTED:'مؤكد',REJECTED:'مرفوض',WITHDRAWN:'منسحب',DRAFT:'مسودة',SUBMITTED:'مقدم',LOCKED:'مقفل',PENDING:'بانتظار الدفع',CONFIRMED:'مؤكد',EXCEPTION:'استثناء',REVERSED:'ملغى',COMMITTED:'اكتمل الاستيراد',COMPLETE:'مكتمل',RUNNING:'قيد العمل',FAILED:'توقف جزئي'};
const label=(value:string)=>stateNames[value]??value;
function TeamActions({team,epoch,onChange}:{team:Team;epoch:string;onChange:()=>Promise<void>}){
 const [amount,setAmount]=useState(''),[currency,setCurrency]=useState(''),[evidence,setEvidence]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function action(kind:'payment'|'contact',payload:Record<string,unknown>){setBusy(true);setError('');try{await call('/teams/'+encodeURIComponent(team.id)+'/'+kind,{epochId:epoch,...payload});await onChange()}catch{setError('لم يُحفظ الإجراء. تحقق من الصلاحية والعهدة والأدلة.')}finally{setBusy(false)}}
 if(!team.canRegister&&!team.canFinance)return null;
 return <details className="team-actions"><summary>إجراءات الفريق التجريبية</summary>
 <p className="muted">تسجيل إداري فقط، لا إرسال رسالة ولا تنفيذ دفع.</p>
 {team.canRegister&&<div className="actions-row"><button className="secondary" disabled={!epoch||busy} onClick={()=>action('contact',{kind:'FEE_INFO_SENT',channel:'WHATSAPP',occurredAt:new Date().toISOString()})}>تم إرسال معلومات الرسوم يدوياً</button><button className="secondary" disabled={!epoch||busy||!['CONFIRMED','EXCEPTION'].includes(team.payment_status)} onClick={()=>action('contact',{kind:'FORM2_LINK_SENT',channel:'WHATSAPP',occurredAt:new Date().toISOString()})}>تم إرسال رابط الاستمارة الثانية يدوياً</button></div>}
 {team.canFinance&&<div className="finance-controls"><label htmlFor={'amount-'+team.id}>المبلغ بالوحدة الصغرى للعملة</label><input id={'amount-'+team.id} dir="ltr" inputMode="numeric" value={amount} onChange={e=>setAmount(e.target.value)}/><label htmlFor={'currency-'+team.id}>رمز العملة</label><input id={'currency-'+team.id} dir="ltr" maxLength={3} value={currency} onChange={e=>setCurrency(e.target.value.toUpperCase())}/><label htmlFor={'evidence-'+team.id}>معرف الإثبات الخاص</label><input id={'evidence-'+team.id} dir="ltr" value={evidence} onChange={e=>setEvidence(e.target.value)}/><button className="primary" disabled={!epoch||busy||!/^\d+$/.test(amount)||!currency||!evidence||['CONFIRMED','EXCEPTION'].includes(team.payment_status)} onClick={()=>action('payment',{expectedRevision:team.payment_revision,status:'CONFIRMED',amountMinor:Number(amount),currency,evidenceRef:evidence,reasonCode:'MANUAL_CONFIRMATION'})}>تأكيد القيد اليدوي</button></div>}
 {error&&<p className="error" role="alert">{error}</p>}</details>
}
export function Registration(){
 const [season,setSeason]=useState(''),[epoch,setEpoch]=useState(''),[source,setSource]=useState<'FORM1'|'FORM2'>('FORM1'),[snapshot,setSnapshot]=useState<unknown>(null),[fileName,setFileName]=useState(''),[preview,setPreview]=useState<Summary|null>(null),[token,setToken]=useState(''),[staged,setStaged]=useState<Summary|null>(null),[teams,setTeams]=useState<Team[]|null>(null),[runs,setRuns]=useState<Run[]|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const clearPreview=()=>{setPreview(null);setToken('');setStaged(null)};
 const refresh=async()=>{const query='?season='+encodeURIComponent(season);setTeams((await call<{teams:Team[]}>('/teams'+query)).teams);try{setRuns((await call<{runs:Run[]}>('/runs'+query)).runs)}catch{setRuns(null)}};
 async function lookup(e:FormEvent){e.preventDefault();setBusy(true);setError('');try{await refresh()}catch{setError('الواجهة غير مفعّلة للحساب أو الموسم الحالي.')}finally{setBusy(false)}}
 async function select(e:ChangeEvent<HTMLInputElement>){
  clearPreview();setSnapshot(null);setFileName('');const file=e.target.files?.[0];if(!file)return;
  if(file.size>500_000){setError('حجم ملف المعاينة أكبر من المسموح في بيئة الاختبار.');return;}
  try{setSnapshot(JSON.parse(await file.text()));setFileName(file.name);setError('')}catch{setError('يرجى اختيار نسخة JSON صحيحة.')}
 }
 async function run(mode:'preview'|'stage'){
  if(!snapshot||!epoch)return;setBusy(true);setError('');
  try{
   if(mode==='preview'){const result=await call<{summary:Summary;previewToken:string}>('/imports/preview',{source,snapshot,epochId:epoch});setPreview(result.summary);setToken(result.previewToken);setStaged(null)}
   else{const result=await call<{summary:Summary}>('/imports/stage',{source,snapshot,epochId:epoch,previewToken:token});setStaged(result.summary);setToken('');if(season)await refresh()}
  }catch{setError('تعذر الاستيراد. تحقق من بنية النسخة والصلاحيات وعهدة الموسم.')}finally{setBusy(false)}
 }
 return <section className="panel registration-panel"><p className="eyebrow">التسجيل والإدارة</p><h2>الفرق واستيراد الاستمارات</h2><p className="muted">معاينة بيانات اختبار اصطناعية فقط؛ لا اتصال بجداول التسجيل الرسمية، ولا دمج أو اعتماد تلقائي.</p>
 <form className="search" onSubmit={lookup}><div><label htmlFor="reg-season">معرّف الموسم</label><input id="reg-season" dir="ltr" value={season} onChange={e=>setSeason(e.target.value)} required maxLength={80}/></div><button className="secondary" disabled={busy} type="submit">عرض الفرق</button></form>
 {teams&&<div className="team-grid" role="region" aria-label="الفرق"><h3>الفرق ({teams.length})</h3>{teams.length===0?<p className="empty">لا توجد فرق ظاهرة ضمن صلاحياتك.</p>:<ul className="team-list">{teams.map(t=><li key={t.id}><strong><bdi>{t.team_name}</bdi></strong><small><bdi>{t.team_code}</bdi> · {t.category==='SCHOOL'?'مدارس':'جامعات'} · {t.expected_size} أعضاء متوقعون</small><div className="team-status"><span className="pill">{label(t.registration_status)}</span><span>{label(t.payment_status)}</span><span>{label(t.roster_submission_status??t.roster_status)}</span></div><TeamActions team={t} epoch={epoch} onChange={refresh}/></li>)}</ul>}</div>}
 <div className="import-area"><h3>استيراد نسخة محفوظة</h3><label htmlFor="source">الاستمارة</label><select id="source" value={source} onChange={e=>{setSource(e.target.value as 'FORM1'|'FORM2');clearPreview()}}><option value="FORM1">التسجيل الأول</option><option value="FORM2">التسجيل الثاني</option></select>
 <label htmlFor="reg-epoch">معرّف عهدة الاختبار</label><input id="reg-epoch" dir="ltr" value={epoch} onChange={e=>{setEpoch(e.target.value);clearPreview()}}/>
 <label htmlFor="snapshot">نسخة JSON اصطناعية</label><input id="snapshot" type="file" accept=".json,application/json" onChange={select}/>{fileName&&<small dir="auto">{fileName}</small>}
 <button className="primary" type="button" disabled={!snapshot||!epoch||busy} onClick={()=>run('preview')}>معاينة دون تعديل</button>
 {preview&&<div className="preview" role="status"><h3>نتيجة المعاينة</h3><div className="metrics"><div><strong>{preview.read}</strong><span>صفوف</span></div><div><strong>{preview.candidates}</strong><span>مرشحة</span></div><div><strong>{preview.repeated}</strong><span>مكررة</span></div><div><strong>{preview.review}</strong><span>مراجعة</span></div></div>{preview.review>0&&<p>تحتاج بعض الصفوف إلى مراجعة بشرية؛ لا تعتمد آلياً.</p>}<button className="secondary" disabled={!token||busy} onClick={()=>run('stage')}>تثبيت النسخة التجريبية في قائمة المراجعة</button></div>}
 {staged&&<p className="notice" role="status">اكتمل الاستيراد التجريبي: {staged.candidates} مرشحة، {staged.review} مراجعة. لا اعتماد للفرق.</p>}
 </div>{error&&<p className="error" role="alert">{error}</p>}
 {runs&&runs.length>0&&<div><h3>آخر عمليات الاستيراد</h3><ul className="team-list">{runs.map(r=><li key={r.id}><strong>{r.source_kind==='FORM1'?'التسجيل الأول':'التسجيل الثاني'}</strong><span>{label(r.checkpoint??r.status)} · {r.row_count} صف · {r.committed_batches??0}/{r.total_batches??0} دفعات</span><small>{label(r.status)}</small></li>)}</ul></div>}
 </section>
}
