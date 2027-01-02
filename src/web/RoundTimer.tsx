import {useEffect,useState} from 'react';
type Clock={startedAt:string|null;endedAt:string|null;durationMs:number|null};
type Props={taskId:string;attemptId:string;attemptState:string;clock?:Clock;serverNow?:string;disabled:boolean;onTiming:(state:string,clock:Clock,serverNow:string)=>void};
export function RoundTimer({taskId,attemptId,attemptState,clock,serverNow,disabled,onTiming}:Props){
 const [offset,setOffset]=useState(serverNow?Date.parse(serverNow)-Date.now():0),[now,setNow]=useState(Date.now()),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{if(serverNow)setOffset(Date.parse(serverNow)-Date.now())},[serverNow]);
 useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),200);return()=>clearInterval(id)},[]);
 const path='/api/v1/robotics/tasks/'+encodeURIComponent(taskId);
 useEffect(()=>{
  if(disabled||attemptState==='ENDED')return;
  let active=true;const poll=async()=>{try{const res=await fetch(path+'/card',{credentials:'same-origin',cache:'no-store'});if(!res.ok)return;const out=await res.json();if(active&&out.attemptId===attemptId&&out.clock)onTiming(out.attemptState,out.clock,out.serverNow)}catch{/* Never start from a stale local schedule. */}};
  const id=setInterval(()=>void poll(),2500);return()=>{active=false;clearInterval(id)};
 },[attemptId,attemptState,disabled,path]);
 const remain=clock?.startedAt&&clock.durationMs?Math.max(0,Math.min(clock.durationMs,Date.parse(clock.startedAt)+clock.durationMs-(now+offset))):null;
 async function send(action:'start'|'end'){
  setBusy(true);setError('');
  try{const response=await fetch(path+'/attempts/'+encodeURIComponent(attemptId)+'/'+action,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:'{}'});if(!response.ok){const out=await response.json().catch(()=>({}));throw Error(out.error??'ROUND_NOT_READY')}const out=await response.json();onTiming(out.state,{startedAt:out.startedAt,endedAt:out.endedAt,durationMs:out.durationMs},out.serverNow)}
  catch(e){setError(e instanceof Error&&e.message==='ROUND_PREREQUISITES'?'لا يمكن بدء الجولة: تحقق من الحضور والتعهدات والفحص والتقرير الهندسي للفريقين.':'لم يؤكد الخادم الإجراء. تحقق من الاتصال وحالة الحلبة ثم حاول مجدداً.')}finally{setBusy(false)}
 }
 if(disabled)return null;
 const seconds=Math.ceil((remain??0)/1000);
 return <div className="round-timer"><div><p className="eyebrow">مؤقت الجولة</p><strong className="clock-value" dir="ltr">{remain===null?'--:--':String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')}</strong><p>{attemptState==='PLANNED'?'بانتظار إشارة الحكم. الموعد لا يبدأ الجولة.':attemptState==='RUNNING'?remain===0?'انتهى الوقت، أكد نهاية الجولة.':'الجولة جارية':'انتهت الجولة'}</p></div>
 {attemptState==='PLANNED'&&<button className="primary" disabled={busy} onClick={()=>void send('start')}>بدء الجولة</button>}
 {attemptState==='RUNNING'&&remain===0&&<button className="primary" disabled={busy} onClick={()=>void send('end')}>تأكيد نهاية الجولة</button>}{error&&<p className="error" role="alert">{error}</p>}</div>
}
