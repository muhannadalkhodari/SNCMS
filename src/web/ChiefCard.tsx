import {PaperChiefPanel} from './PaperChiefPanel.tsx';
import {useEffect,useState} from 'react';
interface ChiefContext {taskId:string;attemptId:string;attemptState:string;match:{status:string;matchId:string|null;revision:number|null;inputDigest:string;missing:string[];differences:string[];breakdown:{slot:string;score:number|null}[]|null};approval:{id:string;revision:number;match_id:string}|null;correction:{id:string;state:string}|null;evidence:unknown[]|null}
const labels:Record<string,string>={PENDING:'بانتظار بطاقة',CONFLICT:'تعارض في المشترك',MATCHED:'تطابق مثبت',REVIEW_REQUIRED:'تحتاج مراجعة'};
export function ChiefCard({taskId,onClose}:{taskId:string;onClose:()=>void}){
 const [ctx,setCtx]=useState<ChiefContext|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[decision,setDecision]=useState(''),[outside,setOutside]=useState(false),[message,setMessage]=useState('');
 const root='/api/v1/robotics/tasks/'+encodeURIComponent(taskId);
 async function read(){setBusy(true);setError('');try{const r=await fetch(root+'/chief',{credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error();setCtx(await r.json() as ChiefContext)}catch{setError('لا تتوفر مهمة مراجعة نشطة لهذا الحساب.')}finally{setBusy(false)}}
 useEffect(()=>{void read()},[taskId]);
 async function act(action:'approve'|'approve-and-announce'|'correction'|'refresh'){
  if(!ctx)return;setBusy(true);setError('');setMessage('');
  const body=action==='approve'||action==='approve-and-announce'?{matchId:ctx.match.matchId,matchRevision:ctx.match.revision,inputDigest:ctx.match.inputDigest,expectedApprovalRevision:ctx.approval?.revision??0,reasonCode:'CHIEF_REVIEWED'}:action==='correction'?{expectedApprovalRevision:ctx.approval?.revision??0,reasonCode:'OUTSIDE_REVIEW',decisionRef:decision,reviewedOutsideSystem:outside}:{};
  try{const r=await fetch(root+'/attempts/'+encodeURIComponent(ctx.attemptId)+'/'+action,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error();setMessage(action==='approve-and-announce'?'تم اعتماد النتيجة وإعلانها للحلبة.':action==='approve'?'تم الاعتماد الداخلي؛ النشر منفصل.':action==='correction'?'سُجل طلب تصحيح؛ يحتفظ النظام بالإصدار السابق.':'تم تحديث المطابقة.');await read()}catch{setError('تعذر تنفيذ الإجراء. أعد قراءة الوقائع والإصدارات، ولا تتجاوز التعارض.')}finally{setBusy(false)}
 }
 return <section className="panel judge-card"><div className="page-head"><h2>مراجعة رئيس الحكام</h2><button className="secondary" onClick={onClose}>إغلاق</button></div>{error&&<p className="error" role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
 {ctx&&<><PaperChiefPanel taskId={taskId} attemptId={ctx.attemptId}/><div className="notice"><strong>{labels[ctx.match.status]??ctx.match.status}</strong>{ctx.approval&&<span>اعتماد داخلي إصدار {ctx.approval.revision}</span>}{ctx.correction&&<span>تصحيح مفتوح — لا نشر</span>}</div>
 {ctx.match.missing.length>0&&<p>البطاقات الناقصة: {ctx.match.missing.join('، ')}</p>}
 {ctx.match.differences.length>0&&<ul>{ctx.match.differences.map(d=><li key={d}><bdi>{d}</bdi></li>)}</ul>}
 {ctx.evidence&&<details><summary>الوقائع المسجلة لكل بطاقة (قراءة فقط)</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}} dir="ltr">{JSON.stringify(ctx.evidence,null,2)}</pre></details>}
 {ctx.match.status==='MATCHED'&&ctx.match.breakdown&&<p>{ctx.match.breakdown.map(b=>b.slot+' : '+b.score).join(' · ')}</p>}
 <button className="secondary" disabled={busy} onClick={()=>act('refresh')}>تحديث المطابقة</button>
 <button className="primary" disabled={busy||ctx.match.status!=='MATCHED'||!ctx.match.matchId||!!ctx.approval&&!ctx.correction||ctx.attemptState!=='ENDED'} onClick={()=>act('approve')}>اعتماد النتيجة داخلياً</button>
 <button className="primary" disabled={busy||ctx.match.status!=='MATCHED'||!ctx.match.matchId||!!ctx.approval&&!ctx.correction||ctx.attemptState!=='ENDED'} onClick={()=>act('approve-and-announce')}>اعتماد وإعلان نتيجة الجولة</button>
 <fieldset><legend>طلب تصحيح بعد مراجعة خارج النظام</legend><p>راجع التسجيل المرئي خارج المنصة. لا رفع فيديو، ولا تعديل لدرجات الحكمين مباشرة.</p><label>مرجع قرار المراجعة<input dir="ltr" value={decision} onChange={e=>setDecision(e.target.value)} maxLength={80}/></label><label><input type="checkbox" checked={outside} onChange={e=>setOutside(e.target.checked)}/> تمت المراجعة خارج النظام</label><button className="secondary" disabled={busy||!outside||!decision||!!ctx.correction||ctx.attemptState!=='ENDED'} onClick={()=>act('correction')}>طلب إصدار جديد من الحكمين</button></fieldset></>}
 </section>
}
