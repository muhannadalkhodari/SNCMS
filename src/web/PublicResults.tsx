import {useEffect,useState} from 'react';
import type {PublicProjection} from '../core/results/publication.ts';
type Release={revision:number;updatedAt:string;projection:PublicProjection;syntheticOnly:true};
type Arena={revision:number;ordinal:number;updatedAt:string;teams:{teamCode:string;score:number}[];syntheticOnly:true};
const labels:Record<string,string>={OVERALL:'الترتيب العام',ROBOTICS:'الروبوتيك',RESEARCH:'البحث',SOCIAL:'التواصل الاجتماعي',EXCELLENCE:'جائزة التميز',COMMITTEE_EXTRA:'قرار اللجنة'};
export function PublicResults({arena=false}:{arena?:boolean}){
 const args=new URLSearchParams(location.search),[season,setSeason]=useState(args.get('season')??''),[category,setCategory]=useState(args.get('category')??''),[value,setValue]=useState<Release|Arena|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const valid=/^[A-Za-z0-9_-]{1,80}$/;
 useEffect(()=>{setValue(null);setError('');if(!valid.test(season)||!valid.test(category))return;const controller=new AbortController();let active=true;
  async function refresh(){setLoading(true);try{const res=await fetch('/api/v1/evaluation/public/'+(arena?'arena':'results')+'/'+encodeURIComponent(season)+'/'+encodeURIComponent(category),{cache:'no-store',credentials:'omit',signal:controller.signal});
   if(res.status===404){if(active){setValue(null);setError('لم تُعتمد نسخة للعرض بعد.')}return}if(!res.ok)throw Error();const data=await res.json() as Release|Arena;if(data.syntheticOnly!==true||!data.updatedAt)throw Error();if(active){setValue(data);setError('')}
  }catch{if(active)setError('تعذر تحديث العرض. تحقق من الاتصال.')}finally{if(active)setLoading(false)}}
  void refresh();const timer=setInterval(()=>void refresh(),15000);return()=>{active=false;controller.abort();clearInterval(timer)};
 },[season,category,arena]);
 const results=value&&'projection' in value?value:null,round=value&&'ordinal' in value?value:null;
 const ordered=[...(results?.projection.teams??[])].sort((a,b)=>(a.ranks.OVERALL??Number.MAX_SAFE_INTEGER)-(b.ranks.OVERALL??Number.MAX_SAFE_INTEGER)||a.teamCode.localeCompare(b.teamCode));
 return <div className="public-shell" dir="rtl"><header className="topbar"><div className="brand"><span className="mark">S<span>N</span>C</span><div><strong dir="ltr">SNCMS</strong><small>تحدي سايبوتس الوطني</small></div></div><span className="pill">بيانات اختبار فقط</span></header>
 <main className="public-main" id="main"><div className="page-head"><div><p className="eyebrow">SNCMS · {arena?'شاشة الحلبة':'نتائج الجمهور'}</p><h1>{arena?'نتائج الجولة المعتمدة':'النتائج المعتمدة'}</h1><p className="lead">العرض من نسخة معتمدة ثابتة فقط. لا تُعرض درجات قيد التحكيم.</p></div><a className="secondary" href="/admin">الإدارة</a></div>
 <form className="panel public-filter" onSubmit={e=>{e.preventDefault();const form=new FormData(e.currentTarget);setSeason(String(form.get('season')));setCategory(String(form.get('category')));}}>
 <div><label htmlFor="season-view">رمز الموسم</label><input id="season-view" name="season" defaultValue={season} required pattern="[A-Za-z0-9_-]{1,80}" dir="ltr"/></div><div><label htmlFor="category-view">رمز الفئة</label><input id="category-view" name="category" defaultValue={category} required pattern="[A-Za-z0-9_-]{1,80}" dir="ltr"/></div><button className="primary">عرض</button></form>
 <div className="notice" role="status"><strong>{value?'الإصدار '+value.revision:loading?'جارٍ التحميل…':'لا نتائج منشورة'}</strong><span>{value?'آخر تحديث: '+new Date(value.updatedAt).toLocaleString('ar-SY',{timeZone:'Asia/Damascus'}):'بانتظار النسخة المعتمدة'}</span></div>
 {error&&<p className="error" role="alert">{error}{value?' · قد تكون النسخة المعروضة قديمة.':''}</p>}
 {round&&<section className="public-round"><h2>الجولة {round.ordinal}</h2><div className="round-grid">{round.teams.map(t=><article key={t.teamCode} className="panel score-tile"><h3 dir="ltr">{t.teamCode}</h3><strong dir="ltr">{t.score}</strong><p>نقطة</p></article>)}</div></section>}
 {results&&<><h2>الفئة {results.projection.category==='SCHOOL'?'المدرسية':'الجامعية'}</h2><div className="public-table-wrap"><table className="public-table"><thead><tr><th>الترتيب</th><th>الفريق</th><th>الروبوتيك</th><th>البحث</th><th>التواصل</th><th>العام</th></tr></thead><tbody>{ordered.map(t=><tr key={t.teamCode}><td>{t.ranks.OVERALL??'—'}</td><td><strong>{t.teamName}</strong><small dir="ltr">{t.teamCode}</small></td><td>{t.robotics??'—'}</td><td>{t.research??'—'}</td><td>{t.social??'—'}</td><td><strong>{t.overall??'—'}</strong></td></tr>)}</tbody></table></div>
 <section className="overview"><article className="panel"><h2>الجوائز</h2>{results.projection.awards.map(a=><p key={a.track+':'+a.place}><strong>{labels[a.track]} · {a.place}</strong><br/>{a.teamName}</p>)}</article><article className="panel"><h2>المتأهلون للمعسكر</h2>{results.projection.camp.map(t=><p key={t.teamCode}><strong>{t.teamName}</strong><br/>{labels[t.basis]}</p>)}</article></section></>}
 </main><footer>عرض تجريبي غير رسمي · SNCMS</footer></div>;
}
