import {useEffect,useState} from 'react';
import type {DisplayRound,Hall} from '../core/robotics/display.ts';
import logo from './snc2027-ar-vertical.webp';
import './display.css';
type Projection={season:string;serverNow:string;halls:Hall[];board:DisplayRound[]};
const labels={NEXT:'قادمة',LIVE:'جارية',REVIEW:'بانتظار الاعتماد',RESULT:'النتيجة',VOID:'ملغاة',CLOSED:'انتهت الجولات',EMPTY:'لا جولات'};
const roundName=(r:DisplayRound)=>r.kind==='SKILLS'?'مهارات '+r.ordinal:r.kind==='TIE_BREAK'?'حسم '+r.ordinal:r.kind==='SUPPORT'?'تعويضية '+r.ordinal:'الجولة '+r.ordinal;
const category=(r:DisplayRound)=>r.category==='SCHOOL'?'المدارس':'الجامعات';
const time=(s:string)=>new Intl.DateTimeFormat('ar-SY',{timeZone:'Asia/Damascus',hour:'2-digit',minute:'2-digit',hour12:false,numberingSystem:'latn'}).format(new Date(s));
const duration=(r:DisplayRound,now:number)=>Math.max(0,Math.ceil((r.startedAt?Date.parse(r.startedAt)+r.durationMs-now:r.durationMs)/1000));
const fmt=(n:number)=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
function Teams({r}:{r:DisplayRound}){return <div className="display-teams">{r.teams.map(t=><article key={t.slot}><small>الفريق {t.slot==='SOLO'?'':t.slot} · {t.code}</small><h2>{t.name}</h2>{r.status==='RESULT'&&t.score!==null&&<b dir="ltr">{t.score}</b>}</article>)}</div>}
export function LiveDisplay({board=false}:{board?:boolean}){
 const [data,setData]=useState<Projection|null>(null),[offset,setOffset]=useState(0),[now,setNow]=useState(Date.now()),[last,setLast]=useState(0),[page,setPage]=useState(0);
 const hallNumber=Number(new URLSearchParams(location.search).get('hall')||1);
 useEffect(()=>{let active=true;let polling=false;const load=async()=>{if(polling)return;polling=true;try{const res=await fetch('/api/v1/robotics/public/displays',{credentials:'omit',cache:'no-store'});if(!res.ok)throw Error();const body=await res.json() as Projection;if(active){const at=Date.now();setData(body);setOffset(Date.parse(body.serverNow)-at);setLast(at)}}catch{/* Keep last verified view, never fabricate an update. */}finally{polling=false}};void load();const timer=setInterval(()=>void load(),1000),clock=setInterval(()=>setNow(Date.now()),250),paging=setInterval(()=>setPage(p=>p+1),12000);return()=>{active=false;clearInterval(timer);clearInterval(clock);clearInterval(paging)}},[]);
 const stale=now-last>5000,serverNow=now+offset,round=data?.halls.find(h=>h.number===hallNumber)?.round;
 const hall=data?.halls.find(h=>h.number===hallNumber);
 const active=data?.board.filter(r=>r.status==='LIVE'||r.status==='REVIEW')??[],others=data?.board.filter(r=>r.status!=='LIVE'&&r.status!=='REVIEW')??[],size=Math.max(1,8-active.length),pages=Math.max(1,Math.ceil(others.length/size)),shown=[...active,...others.slice(page%pages*size,(page%pages+1)*size)];
 return <main className="live-display" dir="rtl">
  <header><div className="display-brand"><img src={logo} alt="شعار تحدي سايبوتس الوطني"/><div><p>تحدي سايبوتس الوطني</p><h1>{board?'جدول الجولات':hall?.label??'شاشة الحلبة'}</h1></div></div><div><bdi className="display-time">{data?time(new Date(serverNow).toISOString()):'—'}</bdi><p className={stale?'display-stale':'display-online'}>{stale?'الاتصال غير متاح · آخر تحديث '+(last?time(new Date(last+offset).toISOString()):'—'):'تحديث مباشر'}</p></div></header>
  {!data?<section className="display-center" role="status"><h2>بانتظار اتصال النظام</h2></section>:board?<section className="display-board">
  <div className="display-board-title"><h2>الجولات الحالية والقادمة خلال ساعة</h2><span>آخر النتائج المعتمدة</span></div>
  <table><thead><tr>{['الوقت','الحلبة','الجولة','الفئة','الفريق A','الفريق B','الحالة','النتيجة'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>{shown.map(r=><tr key={r.hall+'-'+r.ordinal+'-'+r.scheduledAt} className={'display-row '+r.status}><td dir="ltr">{time(r.scheduledAt)}</td><td>{data.halls.find(h=>h.number===r.hall)?.label}</td><td>{roundName(r)}</td><td>{category(r)}</td><td><b>{r.teams[0]?.name??'—'}</b><small>{r.teams[0]?.code}</small></td><td><b>{r.teams[1]?.name??'—'}</b><small>{r.teams[1]?.code}</small></td><td><span className="display-status">{labels[r.status]}</span></td><td dir="ltr">{r.status==='RESULT'?r.teams.map(t=>t.score??'—').join(' : '):'—'}</td></tr>)}</tbody></table>{shown.length===0&&<p className="display-center">لا جولات حالية أو قادمة خلال ساعة.</p>}<p className="display-pages">صفحة {page%pages+1} من {pages}</p></section>:!hall?<div className="display-center"><h2>الحلبة غير متاحة</h2></div>:!round?<div className="display-center"><img className="closing-logo" src={logo} alt="شعار التحدي"/><h2>{labels[hall.state]}</h2></div>:<section className={'display-round '+round.status} key={round.ordinal}>
  <div className="display-round-heading"><span className="display-status">{round.status==='NEXT'?'الجولة التالية':round.status==='LIVE'?'الجولة الحالية':round.status==='RESULT'?'نتيجة الجولة':labels.REVIEW}</span><b>{roundName(round)} · {category(round)}</b></div>
  {round.status==='LIVE'&&<div className="display-countdown" dir="ltr">{stale?'--:--':fmt(duration(round,serverNow))}</div>}
  {round.status==='NEXT'&&<p className="display-next">الموعد المجدول <bdi>{time(round.scheduledAt)}</bdi> · بانتظار إشارة الحكم</p>}
  {round.status==='REVIEW'&&<p className="display-next">انتهى الوقت. تُعرض النتائج بعد اعتماد رئيس الحكام.</p>}
  <Teams r={round}/>
  {round.status==='RESULT'&&<p className="display-next">نتيجة معتمدة · {stale?'بانتظار التحديث':fmt(Math.max(0,Math.ceil((Date.parse(round.announcedAt!)+180000-serverNow)/1000)))}</p>}
 </section>}
 <footer><span>#SNC2027</span><span>{data?.season??'SNCMS'} · عرض للقراءة فقط</span><button onClick={()=>void document.documentElement.requestFullscreen().catch(()=>{})}>ملء الشاشة</button></footer>
 </main>
}
