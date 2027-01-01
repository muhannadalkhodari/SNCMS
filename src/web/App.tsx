import {VolunteerTask} from './VolunteerDesk.tsx';
import {deviceVault} from './offline/vault.ts';
import { useEffect, useState, type FormEvent } from 'react';
import {Registration} from './Registration.tsx';
import {EvaluationCard} from './EvaluationCard.tsx';
import {JudgeCard} from './JudgeCard.tsx';
interface Health {service:string;status:string;mode:string;version:string}
interface Account {userId:string;login:string;expiresAt:string}
interface Task {id:string;kind:string;seasonId:string;categoryId:string;revision:number}
const kinds:Record<string,string>={REGISTRATION:'التسجيل',FINANCE:'الرسوم',SCHEDULE:'الجدولة',INSPECTION:'الفحص التقني',ROBOTICS:'تحكيم الروبوتيك',STATION:'المحطة',RESEARCH:'تحكيم البحث',SOCIAL:'تحكيم التواصل',APPEAL:'الاعتراضات',PAPER:'مراجعة الورق',RESULTS:'النتائج',PUBLICATION:'النشر',VOLUNTEER:'التطوع',TEAM:'الفريق'};
const api='/api/v1';
async function request<T>(path:string,init?:RequestInit):Promise<T>{
  const res=await fetch(api+path,{...init,credentials:'same-origin',cache:'no-store'});
  if(!res.ok)throw new Error(String(res.status));
  return res.status===204?undefined as T:await res.json() as T;
}
function Mark(){return <span className="mark" aria-hidden="true">S<span>N</span>C</span>}
function Status({health,failed}:{health:Health|null;failed:boolean}){
  return <div className="status-strip">
    <span className={'status-dot '+(health?'good':failed?'bad':'')} aria-hidden="true"/>
    <span role="status">{health?'متصل · '+(health.mode==='local'?'محلي':'سحابي'):failed?'الاتصال غير متاح':'جارٍ التحقق من الاتصال'}</span>
    <span className="version" dir="ltr">{health?.version??'—'}</span>
  </div>
}
function Login({onLogin}:{onLogin:(account:Account)=>void}){
  const [login,setLogin]=useState(''),[password,setPassword]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function submit(e:FormEvent){e.preventDefault();setBusy(true);setError('');try{
    onLogin(await request<Account>('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login,password})}));
  }catch(e){setError(e instanceof Error&&e.message==='429'?'محاولات كثيرة. أعد المحاولة لاحقاً.':'تعذر تسجيل الدخول. تحقق من الحساب والاتصال.')}finally{setBusy(false);setPassword('')}}
  return <section className="panel login">
    <p className="eyebrow">حسابك الخاص</p><h2>تسجيل الدخول</h2>
    <p className="muted">استخدم الحساب الذي خصصته لك الإدارة. لا تحتاج إلى تسجيل الدخول إلى Google.</p>
    <form onSubmit={submit}>
      <label htmlFor="login">اسم المستخدم</label><input id="login" required dir="ltr" autoComplete="username" value={login} onChange={e=>setLogin(e.target.value)} maxLength={64}/>
      <label htmlFor="password">كلمة المرور</label><input id="password" required type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} maxLength={256}/>
      <button className="primary" type="submit" disabled={busy}>{busy?'جارٍ الدخول…':'دخول'}</button>
      {error&&<p className="error" role="alert">{error}</p>}
    </form>
  </section>
}
function OwnTasks({field,ownerId}:{field:boolean;ownerId:string}){
  const [judgeTask,setJudgeTask]=useState<string|null>(null),[evaluationTask,setEvaluationTask]=useState<string|null>(null),[volunteerTask,setVolunteerTask]=useState<string|null>(null);
  const [season,setSeason]=useState(''),[tasks,setTasks]=useState<Task[]|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function lookup(e:FormEvent){e.preventDefault();setBusy(true);setError('');setTasks(null);try{
    const data=await request<{tasks:Task[]}>('/auth/tasks?season='+encodeURIComponent(season));setTasks(data.tasks);
  }catch{setError('تعذر تحميل المهام. تحقق من الموسم والاتصال.')}finally{setBusy(false)}}
  return <section className="panel">
    <p className="eyebrow">نطاق صلاحياتك</p><h2>{field?'مهامي الميدانية':'المهام المعيّنة لي'}</h2>
    <p className="muted">تعرض المنصة المهام النشطة التي عيّنتها الإدارة لحسابك فقط.</p>
    <form className="search" onSubmit={lookup}><div><label htmlFor="season">معرّف الموسم</label><input id="season" dir="ltr" value={season} onChange={e=>setSeason(e.target.value)} pattern="[A-Za-z0-9_-]{1,80}" required maxLength={80}/></div><button type="submit" className="primary" disabled={busy}>{busy?'جارٍ التحميل…':'عرض المهام'}</button></form>
    {error&&<p className="error" role="alert">{error}</p>}
    {tasks?.length===0&&<div className="empty" role="status">لا توجد مهام نشطة مخصصة لك في هذا الموسم.</div>}
    {tasks&&tasks.length>0&&<ul className="tasks">{tasks.map(task=><li key={task.id}><div><strong>{kinds[task.kind]??'مهمة'}</strong><small>المعرّف: <bdi>{task.id}</bdi></small></div><span className="pill">الإصدار {task.revision}</span>{field&&task.kind==='ROBOTICS'&&<button type="button" className="secondary" onClick={()=>setJudgeTask(task.id)}>فتح بطاقة الحكم</button>}{field&&['RESEARCH','SOCIAL'].includes(task.kind)&&<button type="button" className="secondary" onClick={()=>setEvaluationTask(task.id)}>فتح التقييم</button>}{task.kind==='VOLUNTEER'&&<button type="button" className="secondary" onClick={()=>setVolunteerTask(task.id)}>فتح المهمة</button>}</li>)}</ul>}
  {volunteerTask&&<VolunteerTask taskId={volunteerTask} onClose={()=>setVolunteerTask(null)}/>}
  {evaluationTask&&<EvaluationCard key={evaluationTask} taskId={evaluationTask} ownerId={ownerId} onClose={()=>setEvaluationTask(null)}/>}
  {judgeTask&&<JudgeCard key={judgeTask} taskId={judgeTask} ownerId={ownerId} onClose={()=>setJudgeTask(null)}/>}
  </section>
}
export function App(){
  const field=location.pathname.startsWith('/judge')||location.pathname.startsWith('/desk')||location.pathname.startsWith('/field');
  const [health,setHealth]=useState<Health|null>(null),[failed,setFailed]=useState(false),[account,setAccount]=useState<Account|null>(null),[checking,setChecking]=useState(true),[authError,setAuthError]=useState('');
  useEffect(()=>{const controller=new AbortController();
    request<Health>('/health',{signal:controller.signal}).then(setHealth).catch(()=>{if(!controller.signal.aborted)setFailed(true)});
    request<Account>('/auth/me',{signal:controller.signal}).then(setAccount).catch(()=>{}).finally(()=>{if(!controller.signal.aborted)setChecking(false)});
    return()=>controller.abort();
  },[]);
  async function logout(){deviceVault.lock();try{await request('/auth/logout',{method:'POST'});setAccount(null);setAuthError('')}catch{setAuthError('تعذر إنهاء الجلسة. حاول مجدداً عند توفر الاتصال.')}}
  return <div className={'shell '+(field?'field':'admin')}>
    <a className="skip" href="#main">انتقل إلى المحتوى</a>
    <header className="topbar"><div className="brand"><Mark/><div><strong dir="ltr">SNCMS</strong><small>تحدي سايبوتس الوطني</small></div></div><Status health={health} failed={failed}/></header>
    <div className="layout">
      <aside className="nav"><div className="nav-heading">مساحة العمل</div><nav aria-label="واجهات النظام">
        <a href="/certificates">الشهادات</a>
        <a href="/skills">المهارات</a>
        <a href="/volunteers">المتطوعون</a>
        <a href="/paper">التحكيم الورقي</a>
        <a href="/offline">مهام محفوظة</a>
        <a href="/results">نتائج الجمهور</a><a href="/arena">شاشة الحلبة</a>
        <a className={!field?'active':''} href="/admin" aria-current={!field?'page':undefined}><span aria-hidden="true">▦</span> الإدارة</a>
        <a className={field?'active':''} href="/judge" aria-current={field?'page':undefined}><span aria-hidden="true">◉</span> العمل الميداني</a>
      </nav><div className="nav-note">نسخة تطوير<br/>بيانات اختبار فقط</div></aside>
      <main id="main">
        <div className="page-head"><div><p className="eyebrow">SNCMS / {field?'الميدان':'الإدارة'}</p><h1>{field?'واجهة العمل الميداني':'لوحة إدارة التحدي'}</h1><p className="lead">{field?'وصول مبسط للمهام من هاتف الحكم والمنظم.':'إدارة الموسم والفرق والعمليات من مساحة عمل موحدة.'}</p></div>{account&&<button type="button" className="secondary" onClick={logout}>تسجيل الخروج</button>}</div>
        {authError&&<p className="error" role="alert">{authError}</p>}
        <div className="notice" role="note"><strong>بيئة تطوير</strong><span>لا بيانات فعلية أو نتائج رسمية؛ الصلاحيات والواجهات التشغيلية تضاف تدريجياً.</span></div>
        {checking?<section className="panel" role="status">جارٍ التحقق من الجلسة…</section>:account?<><section className="account panel"><div><p className="eyebrow">الجلسة الحالية</p><h2>مرحباً، <bdi>{account.login}</bdi></h2><p className="muted">لا تمنح الجلسة وحدها صلاحية اعتماد أو نشر.</p></div><span className="pill">جلسة نشطة</span></section><OwnTasks field={field} ownerId={account.userId}/>{!field&&<Registration/>}</>:<Login onLogin={setAccount}/>}
        {!field&&<section className="overview" aria-label="أقسام قيد البناء"><article className="panel mini"><span className="category stripe">إدارة</span><h3>المواسم والفرق</h3><p>قيد البناء · Sprint 2</p></article><article className="panel mini research"><span className="category stripe">تحكيم</span><h3>المسابقات</h3><p>قيد البناء · بلا نتائج</p></article><article className="panel mini social"><span className="category stripe">تشغيل</span><h3>التقارير والنشر</h3><p>قيد البناء · غير متاح</p></article></section>}
      </main>
    </div>
    <footer><span>SNCMS · نظام إدارة تحدي سايبوتس الوطني</span><span>نسخة تجريبية خاصة بالاختبار</span></footer>
  </div>
}
