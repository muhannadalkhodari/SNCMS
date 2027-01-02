import {committeeDesk,committeeAction} from './committee.ts';
import {seasonSettings,seasonSettingsAction} from './season-settings.ts';
import {readPublicResult} from '../results/publication.ts';
import {evaluationStaffTeams,evaluationStaffDesk,assignEvaluationStaff} from './evaluation-staff.ts';
import {tieDesk,tieAction} from './tie-breaks.ts';
import {specialDesk,specialAction} from './special-rounds.ts';
import {conductDesk,conductTeam,conductAction} from './conduct.ts';
import {skillsDesk,skillsAction} from './skills.ts';
import {productCertificateDesk,productCertificateAction} from './certificates.ts';
import {volunteerDesk,volunteerAction,productVolunteerTask,productVolunteerEvent} from './volunteers.ts';
import {appealDesk,appealChoices,receiveProductAppeal,appealReviewInfo,decideProductAppeal} from './appeals.ts';
import {phaseDesk,publishPhase,publicPhase} from './phases.ts';
import {scheduleDesk,scheduleDetail,createScheduleDraft,editScheduleDraft,approveScheduleDraft} from './schedule.ts';
import {isPurpose,saveEvidence,listEvidence,readEvidence,readEvaluationEvidence,evidenceLimit} from './evidence.ts';
import {rosterReviewDesk,actionRoster,confirmReceipt} from './registration-review.ts';
import {deliveryDesk,deliveryTeams,deliveryAction} from './delivery.ts';
import {productTasks} from './tasks.ts';
import {resultsDesk,resultsAction,publicActiveResults} from './results.ts';
import {staffingDetails,prepareRoundStaff,drawForTask,assignProductStaff} from './staffing.ts';
import {productTeamDetail} from './team-detail.ts';
import {checkinTeams,checkinDetail,changeCheckin,changeOriginal,inspectionDetail,changeInspection} from './operations.ts';
import type {ImportKeys} from '../registration/crypto.ts';
import {createStaffAccount,changeStaffRole,assignableSeasonRoles} from './accounts.ts';
import {Hono} from 'hono';
import {getCookie} from 'hono/cookie';
import {stmt,type Database} from '../db/port.ts';
import type {AuthOptions} from '../auth/http.ts';
import {activeSeason} from '../season/active.ts';
import {permits} from '../access/policy.ts';
import type {Principal} from '../auth/service.ts';
type Scope={id:string;code:string;label:string};
const roleNames:Record<string,string>={SYSTEM_ADMIN:'مسؤول النظام',SEASON_ADMIN:'مدير الموسم',REGISTRATION:'التسجيل',FINANCE:'الرسوم',SCHEDULER:'الجدولة',RECEPTION:'الاستقبال',DELIVERY:'التسليم',INSPECTOR:'الفحص',ROBOTICS_JUDGE:'حكم الروبوتيك',STATION:'المحطة',RESEARCH_JUDGE:'حكم البحث',SOCIAL_JUDGE:'حكم التواصل',COMPETITION_CHIEF:'رئيس الحكام',APPEALS_DESK:'الاعتراضات',PAPER_REVIEWER:'المراجعة الورقية',RESULTS:'النتائج',PUBLISHER:'النشر',VOLUNTEER:'متطوع',TEAM_REP:'ممثل الفريق'};
export interface ProductRuntime{db:Database;authority:'LOCAL'|'CLOUD';syntheticOnly:true;registrationKeys?:ImportKeys;hostedPreview?:boolean;allowAccountCreate?:boolean}
export function productRoutes(auth:AuthOptions,r:ProductRuntime){
 if(!r.syntheticOnly)throw Error('PRODUCT_RUNTIME_NOT_ACCEPTED');
 const app=new Hono(),cookie=auth.secureCookies?'__Host-sncms_session':'sncms_dev_session';
 async function context(p:Principal){
  const season=await activeSeason(r.db),categories=await r.db.query<Scope>(stmt('SELECT id,code,label FROM category WHERE season_id=? ORDER BY code',season.id));
  const grants=await r.db.query<{role_code:string;category_id:string|null;task_id:string|null}>(stmt("SELECT role_code,category_id,task_id FROM role_assignment WHERE season_id=? AND user_id=? AND state='ACTIVE' AND (valid_until IS NULL OR valid_until>?)",season.id,p.userId,new Date().toISOString()));
  const teamCategories=await Promise.all(categories.map(async cat=>({cat,read:await permits(r.db,p,'registration.read',{seasonId:season.id,categoryId:cat.id})||await permits(r.db,p,'registration.review',{seasonId:season.id,categoryId:cat.id})||await permits(r.db,p,'finance.status',{seasonId:season.id,categoryId:cat.id})||await permits(r.db,p,'finance.review',{seasonId:season.id,categoryId:cat.id}),schedule:await permits(r.db,p,'schedule.read',{seasonId:season.id,categoryId:cat.id})})));
  const manager=await permits(r.db,p,'season.configure',{seasonId:season.id}),systemAdmin=await permits(r.db,p,'technical.configure',{seasonId:season.id});
  return {season,categories,grants,teamCategories,manager,systemAdmin};
 }
 app.get('/available',c=>c.json({available:true,syntheticOnly:true}));
 app.get('/public/phase/:code/:kind',async c=>{try{const v=await publicPhase(r.db,c.req.param('code'),c.req.param('kind'));return v?c.json(v):c.json({error:'NOT_RELEASED'},404)}catch{return c.json({error:'NOT_RELEASED'},404)}});
 app.get('/public/results/:code',async c=>{try{const r0=await publicActiveResults(r.db,c.req.param('code'));return r0?c.json(r0):c.json({error:'NOT_RELEASED'},404)}catch{return c.json({error:'NOT_RELEASED'},404)}});
 app.use('*',async(c,next)=>{const token=getCookie(c,cookie),p=token?await auth.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);await next()});
 async function principal(token:string|undefined){return token?(await auth.service.authenticate(token))!:null!}
 app.get('/context',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  try{const v=await context(p);return c.json({season:{title:v.season.title,id:v.season.id,epochId:v.season.epoch_id,timezone:v.season.timezone,authority:v.season.authority,hostedPreview:!!r.hostedPreview},categories:v.categories,assignableRoles:v.manager?assignableSeasonRoles.map(code=>({code,label:roleNames[code]})):[],roles:[...new Set(v.grants.map(g=>g.role_code))].map(code=>({code,label:roleNames[code]??code})),access:{teams:v.teamCategories.some(x=>x.read),schedule:v.teamCategories.some(x=>x.schedule),schedulePlanner:v.manager||await permits(r.db,p,'schedule.write',{seasonId:v.season.id}),personnel:v.manager||v.systemAdmin,seasonSettings:v.manager,evaluationStaff:v.manager||v.teamCategories.some(x=>v.grants.some(g=>g.role_code==='SEASON_ADMIN'&&g.category_id===x.cat.id)),archive:v.manager,accounts:v.manager||v.systemAdmin,accountCreate:v.manager&&r.allowAccountCreate!==false,appeals:v.manager||v.grants.some(g=>g.role_code==='APPEALS_DESK'),delivery:v.manager||v.grants.some(g=>g.role_code==='DELIVERY'),checkin:v.manager||v.grants.some(g=>g.role_code==='RECEPTION'),results:v.manager||v.grants.some(g=>['RESULTS','PUBLISHER'].includes(g.role_code)),skills:v.manager||v.grants.some(g=>['RESULTS','SCHEDULER'].includes(g.role_code))}})}catch{return c.json({error:'ACTIVE_SEASON_REQUIRED'},409)}
 });
 app.get('/dashboard',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);try{
   const v=await context(p);let teams=0,paid=0,locked=0,rounds=0,running=0,completed=0;const count=async(q:string,...args:string[])=>(await r.db.query<{n:number}>(stmt(q,...args)))[0]?.n??0;
   for(const x of v.teamCategories){if(x.read){teams+=await count('SELECT COUNT(*) n FROM team WHERE season_id=? AND category_id=?',v.season.id,x.cat.id);locked+=await count("SELECT COUNT(*) n FROM team WHERE season_id=? AND category_id=? AND roster_status='LOCKED'",v.season.id,x.cat.id);paid+=await count("SELECT COUNT(*) n FROM team t WHERE t.season_id=? AND t.category_id=? AND (SELECT status FROM payment p WHERE p.team_id=t.id ORDER BY review_revision DESC LIMIT 1) IN('CONFIRMED','EXCEPTION')",v.season.id,x.cat.id)}
    if(x.schedule){rounds+=await count("SELECT COUNT(*) n FROM round WHERE season_id=? AND category_id=? AND state NOT IN('DRAFT','VOID')",v.season.id,x.cat.id);running+=await count("SELECT COUNT(*) n FROM round WHERE season_id=? AND category_id=? AND state='RUNNING'",v.season.id,x.cat.id);completed+=await count("SELECT COUNT(*) n FROM round WHERE season_id=? AND category_id=? AND state='ENDED'",v.season.id,x.cat.id)}}
   const tasks=await count("SELECT COUNT(*) n FROM scoped_task WHERE season_id=? AND assigned_user_id=? AND state='ACTIVE'",v.season.id,p.userId);
   return c.json({teams:v.teamCategories.some(x=>x.read)?{total:teams,paid,locked}:null,rounds:v.teamCategories.some(x=>x.schedule)?{total:rounds,running,completed}:null,tasks});
  }catch{return c.json({error:'ACTIVE_SEASON_REQUIRED'},409)}
 });
 app.get('/tasks',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  try{return c.json({tasks:await productTasks(r.db,p,c.req.query('kind')??'')})}catch{return c.json({error:'TASKS_REVIEW_REQUIRED'},409)}
 });
 app.get('/certificates/:code',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await productCertificateDesk(r.db,p,c.req.param('code'),r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/certificates/:code/:action',async c=>{const p=await principal(getCookie(c,cookie));if(!p||!r.registrationKeys)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>2000)throw Error('INVALID_REQUEST');return c.json(await productCertificateAction(r.db,p,r.registrationKeys,c.req.param('code'),c.req.param('action'),JSON.parse(raw),r.authority))}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.get('/volunteers',async c=>{const p=await principal(getCookie(c,cookie));if(!p||!r.registrationKeys)return c.json({error:'NOT_FOUND'},404);try{return c.json(await volunteerDesk(r.db,r.registrationKeys,p,r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/volunteer-task/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await productVolunteerTask(r.db,p,r.authority,c.req.param('id')))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/volunteer-task/:id/event',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>1000)throw Error('INVALID_REQUEST');return c.json(await productVolunteerEvent(r.db,p,r.authority,c.req.param('id'),JSON.parse(raw)),201)}catch{return c.json({error:'REVIEW_REQUIRED'},409)}});
 app.post('/volunteers/:action',async c=>{const p=await principal(getCookie(c,cookie));if(!p||!r.registrationKeys)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>8000)throw Error('INVALID_REQUEST');const b=JSON.parse(raw);if(!b||typeof b!=='object'||Array.isArray(b))throw Error('INVALID_REQUEST');return c.json(await volunteerAction(r.db,r.registrationKeys,p,r.authority,c.req.param('action'),b),201)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.get('/season-settings',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await seasonSettings(r.db,p,r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/season-settings/:action',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>4000)throw Error('INVALID_REQUEST');const b=JSON.parse(raw);if(!b||typeof b!=='object'||Array.isArray(b))throw Error('INVALID_REQUEST');return c.json(await seasonSettingsAction(r.db,p,r.authority,c.req.param('action'),b),201)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'CONFIGURATION_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.get('/evaluation-staff',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await evaluationStaffTeams(r.db,p,r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/evaluation-staff/:id/:component',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await evaluationStaffDesk(r.db,p,c.req.param('id'),c.req.param('component'),r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/evaluation-staff/:id/:component',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>2000)throw Error('INVALID_REQUEST');const b=JSON.parse(raw);if(!b||Object.keys(b).length!==3||typeof b.digest!=='string'||typeof b.chief!=='string'||!Array.isArray(b.judges)||b.judges.some((j:unknown)=>typeof j!=='string'))throw Error('INVALID_REQUEST');return c.json(await assignEvaluationStaff(r.db,p,c.req.param('id'),c.req.param('component'),b,r.authority),201)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'ASSIGNMENT_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.get('/evaluation-file/:task',async c=>{const p=await principal(getCookie(c,cookie));if(!p||!r.registrationKeys)return c.json({error:'NOT_FOUND'},404);try{const bytes=await readEvaluationEvidence(r.db,r.registrationKeys,p,c.req.param('task'),r.authority);return new Response(new Uint8Array(bytes),{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="evaluation-material.pdf"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/evidence/:id',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p||!r.registrationKeys)return c.json({error:'NOT_FOUND'},404);
  try{const bytes=await readEvidence(r.db,r.registrationKeys,p,c.req.param('id'));return new Response(new Uint8Array(bytes),{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="private-evidence.pdf"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})}catch{return c.json({error:'NOT_FOUND'},404)}
 });
 app.get('/evidence/:team/:purpose',async c=>{
  const p=await principal(getCookie(c,cookie)),purpose=c.req.param('purpose');if(!p||!isPurpose(purpose))return c.json({error:'NOT_FOUND'},404);
  try{return c.json({files:await listEvidence(r.db,p,c.req.param('team'),purpose)})}catch{return c.json({error:'NOT_FOUND'},404)}
 });
 app.post('/evidence/:team/:purpose',async c=>{
  const p=await principal(getCookie(c,cookie)),purpose=c.req.param('purpose');if(!p||!r.registrationKeys||!isPurpose(purpose))return c.json({error:'NOT_FOUND'},404);
  if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);
  if(c.req.header('Content-Type')!=='application/pdf')return c.json({error:'INVALID_PDF'},400);
  try{const bytes=new Uint8Array(await c.req.arrayBuffer());if(bytes.length>evidenceLimit)return c.json({error:'REQUEST_TOO_LARGE'},413);return c.json(await saveEvidence(r.db,r.registrationKeys,p,c.req.param('team'),purpose,bytes,r.authority),201)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'EVIDENCE_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });
 app.get('/roster/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p||!r.registrationKeys)return c.json({error:'NOT_FOUND'},404);try{return c.json(await rosterReviewDesk(r.db,r.registrationKeys,p,c.req.param('id')))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/delivery',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json({teams:await deliveryTeams(r.db,p)})}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/delivery/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await deliveryDesk(r.db,p,c.req.param('id')))}catch{return c.json({error:'NOT_FOUND'},404)}});
 for(const section of ['roster','delivery','receipt'] as const)app.post('/'+section+'/:id/:action',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p||!r.registrationKeys)return c.json({error:'NOT_FOUND'},404);
  if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);
  if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  try{const raw=await c.req.text();if(raw.length>45000)return c.json({error:'INVALID_REQUEST'},400);const b=JSON.parse(raw);if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);
   const id=c.req.param('id'),action=c.req.param('action');if(!id||!action)return c.json({error:'INVALID_REQUEST'},400);if(section==='roster')return c.json(await actionRoster(r.db,r.registrationKeys,p,id,action,b,r.authority),201);
   if(section==='delivery')return c.json(await deliveryAction(r.db,p,id,action,b,r.authority),201);
   if(section==='receipt'&&action==='confirm')return c.json(await confirmReceipt(r.db,p,id,b,r.authority),201);
   return c.json({error:'NOT_FOUND'},404);
  }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });
 app.get('/teams/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);try{return c.json(await productTeamDetail(r.db,p,c.req.param('id'),r.registrationKeys))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/checkin',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);const day=Number(c.req.query('day')??1);if(day!==1&&day!==2)return c.json({error:'INVALID_DAY'},400);try{return c.json(await checkinTeams(r.db,p,day))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/checkin/:teamId',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);const day=Number(c.req.query('day')??1);if(day!==1&&day!==2)return c.json({error:'INVALID_DAY'},400);try{return c.json(await checkinDetail(r.db,p,c.req.param('teamId'),day,r.registrationKeys))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/inspection/:taskId',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);try{return c.json(await inspectionDetail(r.db,p,c.req.param('taskId')))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/operations/:kind/:id',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);
  if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  try{const raw=await c.req.text();if(raw.length>2048)return c.json({error:'INVALID_REQUEST'},400);const b=JSON.parse(raw),id=c.req.param('id'),kind=c.req.param('kind');
   if(!b||typeof b!=='object'||Array.isArray(b)||!Number.isSafeInteger(b.revision)||b.revision<0)return c.json({error:'INVALID_REQUEST'},400);
   if(kind==='attendance'&&Object.keys(b).length===5&&[1,2].includes(b.day)&&typeof b.id==='string'&&['MEMBER','SUPERVISOR'].includes(b.kind)&&['PRESENT','ABSENT','REVIEW_REQUIRED'].includes(b.state))return c.json(await changeCheckin(r.db,p,id,b,r.authority,r.registrationKeys),201);
   if(kind==='original'&&Object.keys(b).length===3&&Number.isSafeInteger(b.ordinal)&&typeof b.present==='boolean')return c.json(await changeOriginal(r.db,p,id,b,r.authority,r.registrationKeys),201);
   if(kind==='inspection'&&Object.keys(b).length===6&&['widthMm','lengthMm','heightMm'].every(k=>Number.isSafeInteger(b[k]))&&typeof b.manualWireless==='boolean'&&typeof b.safeObserved==='boolean')return c.json(await changeInspection(r.db,p,id,b,r.authority),201);
   return c.json({error:'INVALID_REQUEST'},400)
  }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });
 app.get('/personnel',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  const v=await context(p);if(!v.manager&&!v.systemAdmin)return c.json({error:'NOT_FOUND'},404);
  const users=await r.db.query<{id:string;login:string;state:string;display_name:string;kind:string}>(stmt(`SELECT DISTINCT u.id,u.login,u.state,coalesce(sp.display_name,u.login) display_name,coalesce(sp.kind,'STAFF') kind FROM user_account u LEFT JOIN staff_profile sp ON sp.user_id=u.id AND sp.season_id=? WHERE sp.user_id IS NOT NULL OR EXISTS(SELECT 1 FROM role_assignment r WHERE r.user_id=u.id AND r.season_id=?) ORDER BY display_name LIMIT 500`,v.season.id,v.season.id));
  const roles=await r.db.query<{user_id:string;role_code:string;category_id:string|null;state:string}>(stmt('SELECT DISTINCT user_id,role_code,category_id,state FROM role_assignment WHERE season_id=? AND state=? ORDER BY role_code',v.season.id,'ACTIVE'));
  return c.json({people:users.map(u=>({id:u.id,login:u.login,name:u.display_name,kind:u.kind,state:u.state,roles:roles.filter(g=>g.user_id===u.id).map(g=>({code:g.role_code,label:roleNames[g.role_code]??g.role_code,category:g.category_id?v.categories.find(c=>c.id===g.category_id)?.code:null,categoryId:g.category_id}))}))});
 });
 app.post('/accounts',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);if(r.allowAccountCreate===false)return c.json({error:'PREVIEW_ACCOUNT_CREATION_OFFLINE_ONLY'},409);
  if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);
  if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  try{const raw=await c.req.text();if(raw.length>2048)return c.json({error:'INVALID_REQUEST'},400);const b=JSON.parse(raw);
   if(!b||Object.keys(b).length!==6||!['login','name','password','kind'].every(k=>typeof b[k]==='string')||!(b.role===null||typeof b.role==='string')||!(b.categoryId===null||typeof b.categoryId==='string'))return c.json({error:'INVALID_REQUEST'},400);
   return c.json(await createStaffAccount(r.db,p,b,r.authority),201)
  }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'ACCOUNT_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });
 app.post('/accounts/:id/role',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);
  if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  try{const b=await c.req.json<Record<string,unknown>>();if(!b||Object.keys(b).length!==3||!['GRANT','REVOKE'].includes(String(b.action))||typeof b.role!=='string'||!(b.categoryId===null||typeof b.categoryId==='string'))return c.json({error:'INVALID_REQUEST'},400);
   return c.json(await changeStaffRole(r.db,p,c.req.param('id'),{action:b.action as 'GRANT'|'REVOKE',role:b.role,categoryId:b.categoryId},r.authority))
  }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'ROLE_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });
 app.get('/committee/:code',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await committeeDesk(r.db,p,c.req.param('code'),r.authority))}catch{return c.json({error:'REVIEW_REQUIRED'},409)}});
 app.post('/committee/:code/:action',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>50000)throw Error('INVALID_REQUEST');const b=JSON.parse(raw);if(!b||typeof b!=='object'||Array.isArray(b))throw Error('INVALID_REQUEST');return c.json(await committeeAction(r.db,p,c.req.param('code'),r.authority,c.req.param('action'),b),201)}catch{return c.json({error:'COMMITTEE_REVIEW_REQUIRED'},409)}});
 app.get('/results/:code',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);try{return c.json(await resultsDesk(r.db,p,c.req.param('code'),r.authority))}catch{return c.json({error:'REVIEW_REQUIRED'},409)}});
 app.post('/skills/:code/:action',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>2000)throw Error('INVALID_REQUEST');return c.json(await skillsAction(r.db,p,c.req.param('code'),c.req.param('action'),JSON.parse(raw),r.authority),201)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.get('/skills/:code',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);try{return c.json(await skillsDesk(r.db,p,c.req.param('code'),r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/results/:code/:action',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);
  if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  try{const b=await c.req.json<Record<string,unknown>>();if(!b||Object.keys(b).length!==2||!Number.isSafeInteger(b.revision)||typeof b.privacyReviewed!=='boolean')return c.json({error:'INVALID_REQUEST'},400);
  return c.json(await resultsAction(r.db,p,c.req.param('code'),c.req.param('action'),Number(b.revision),b.privacyReviewed,r.authority),201)}catch{return c.json({error:'RESULT_REVIEW_REQUIRED'},409)}
 });
 app.get('/staffing/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);try{return c.json(await staffingDetails(r.db,p,c.req.param('id')))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/staffing/:action/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  try{const raw=await c.req.text();if(raw.length>2048)return c.json({error:'INVALID_REQUEST'},400);const b=JSON.parse(raw),id=c.req.param('id'),action=c.req.param('action');if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);
   if(action==='prepare'&&Object.keys(b).length===2&&typeof b.judgeId==='string'&&typeof b.chiefId==='string')return c.json(await prepareRoundStaff(r.db,p,id,b,r.authority),201);
   if(action==='draw'&&!Object.keys(b).length)return c.json(await drawForTask(r.db,p,id,r.authority),201);
   if(action==='assign'&&Object.keys(b).length===5&&Number.isSafeInteger(b.revision)&&['SINGLE','DUAL'].includes(b.mode)&&typeof b.judgeA==='string'&&(b.judgeB===null||typeof b.judgeB==='string')&&typeof b.camera==='string')return c.json(await assignProductStaff(r.db,p,id,b,r.authority),201);
   return c.json({error:'INVALID_REQUEST'},400)
  }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'STAFFING_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });
 app.get('/conduct',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await conductDesk(r.db,p))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/conduct/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await conductTeam(r.db,p,c.req.param('id'),r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/conduct/:id/:action',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>2048)throw Error('INVALID_REQUEST');const b=JSON.parse(raw);if(!b||typeof b!=='object'||Array.isArray(b))throw Error('INVALID_REQUEST');return c.json(await conductAction(r.db,p,c.req.param('id'),c.req.param('action'),b,r.authority),201)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'CONDUCT_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.get('/appeals',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await appealDesk(r.db,p))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/appeals/choices/:team',async c=>{const p=await principal(getCookie(c,cookie));if(!p||!r.registrationKeys)return c.json({error:'NOT_FOUND'},404);try{return c.json(await appealChoices(r.db,p,r.registrationKeys,c.req.param('team')))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/appeals/review/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await appealReviewInfo(r.db,p,c.req.param('id')))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/appeals/:action/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p||!r.registrationKeys)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  try{const raw=await c.req.text();if(raw.length>4000)return c.json({error:'INVALID_REQUEST'},400);const b=JSON.parse(raw);if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);const action=c.req.param('action'),id=c.req.param('id');
  if(action==='receive')return c.json(await receiveProductAppeal(r.db,p,r.registrationKeys,id,b,r.authority),201);
  if(action==='decide')return c.json(await decideProductAppeal(r.db,p,id,b,r.authority),201);
  return c.json({error:'NOT_FOUND'},404)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'APPEAL_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });
 app.get('/phase/:code/:kind',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await phaseDesk(r.db,p,c.req.param('code'),c.req.param('kind'),r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/phase/:code/:kind',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);
  try{const b=await c.req.json<Record<string,unknown>>();if(!Number.isSafeInteger(b.revision))return c.json({error:'INVALID_REQUEST'},400);return c.json(await publishPhase(r.db,p,c.req.param('code'),c.req.param('kind'),Number(b.revision),r.authority),201)}catch{return c.json({error:'PHASE_REVIEW_REQUIRED'},409)}
 });
 app.get('/tie-breaks/:code',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await tieDesk(r.db,p,c.req.param('code'),r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/tie-breaks/:code/:action',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>3000)throw Error('INVALID_REQUEST');const b=JSON.parse(raw);if(!b||typeof b!=='object'||Array.isArray(b))throw Error('INVALID_REQUEST');return c.json(await tieAction(r.db,p,c.req.param('code'),c.req.param('action'),b,r.authority),201)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.get('/special/:code',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await specialDesk(r.db,p,c.req.param('code'),r.authority))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/special/:code/:action',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);try{const raw=await c.req.text();if(raw.length>3000)throw Error('INVALID_REQUEST');const b=JSON.parse(raw);if(!b||typeof b!=='object'||Array.isArray(b))throw Error('INVALID_REQUEST');return c.json(await specialAction(r.db,p,c.req.param('code'),c.req.param('action'),b,r.authority),201)}catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 app.get('/planner',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await scheduleDesk(r.db,p))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.get('/planner/:id',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{return c.json(await scheduleDetail(r.db,p,c.req.param('id')))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/planner/:action',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);if(c.req.header('Origin')!==auth.origin)return c.json({error:'FORBIDDEN'},403);
  if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
  try{const raw=await c.req.text();if(raw.length>8000)return c.json({error:'INVALID_REQUEST'},400);const b=JSON.parse(raw),a=c.req.param('action');if(!b||typeof b!=='object'||Array.isArray(b))return c.json({error:'INVALID_REQUEST'},400);
   if(a==='create'&&Array.isArray(b.windows)&&typeof b.slotMinutes==='number'&&typeof b.restMinutes==='number')return c.json(await createScheduleDraft(r.db,p,b,r.authority),201);
   if(a==='edit'&&typeof b.id==='string'&&Number.isSafeInteger(b.revision)&&typeof b.roundId==='string'&&typeof b.field==='string'&&typeof b.start==='string')return c.json(await editScheduleDraft(r.db,p,b.id,b,r.authority),201);
   if(a==='approve'&&typeof b.id==='string'&&Number.isSafeInteger(b.revision))return c.json(await approveScheduleDraft(r.db,p,b.id,b.revision,r.authority),201);
   return c.json({error:'INVALID_REQUEST'},400);
  }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':e instanceof Error&&e.message==='ACTIVE_OPERATIONS_BLOCK_REPLACEMENT'?'ACTIVE_OPERATIONS_BLOCK_REPLACEMENT':'SCHEDULE_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}
 });
 app.get('/schedule',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  const v=await context(p);if(!v.teamCategories.some(x=>x.schedule))return c.json({error:'NOT_FOUND'},404);
  const rows=[];
  for(const x of v.teamCategories.filter(y=>y.schedule))rows.push(...await r.db.query(stmt(`SELECT r.id,r.kind,r.ordinal,r.state,c.code category,g.wave,sl.starts_at,sl.ends_at,vr.label arena,
 (SELECT group_concat(t.team_code||' · '||coalesce(t.final_name,t.initial_name),' / ') FROM round_slot rs JOIN team t ON t.id=rs.team_id AND t.season_id=rs.season_id WHERE rs.round_id=r.id ORDER BY rs.slot) teams
 FROM round r JOIN category c ON c.id=r.category_id JOIN schedule_slot sl ON sl.id=r.schedule_slot_id JOIN venue_resource vr ON vr.id=sl.resource_id JOIN schedule_proposal sp ON sp.id=sl.proposal_id LEFT JOIN competition_round_group g ON g.round_id=r.id
 WHERE r.season_id=? AND r.category_id=? AND sl.state='ACTIVE' AND sp.status='APPROVED' ORDER BY sl.starts_at LIMIT 1000`,v.season.id,x.cat.id)));
  return c.json({rounds:rows});
 });
 app.get('/archive',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  const v=await context(p);if(!v.manager)return c.json({error:'NOT_FOUND'},404);
  // Historical season metadata and only final released, allowlisted snapshots, never private records.
  return c.json({seasons:await r.db.query(stmt("SELECT slug,title,event_day1,event_day2 FROM season WHERE status='ARCHIVED' ORDER BY event_day1 DESC LIMIT 50"))});
 });
 app.get('/archive/:slug',async c=>{const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'NOT_FOUND'},404);try{const v=await context(p);if(!v.manager)throw Error('NOT_FOUND');const season=(await r.db.query<{id:string;title:string;event_day1:string|null;event_day2:string|null}>(stmt("SELECT id,title,event_day1,event_day2 FROM season WHERE slug=? AND status='ARCHIVED'",c.req.param('slug'))))[0];if(!season)throw Error('NOT_FOUND');const cats=await r.db.query<{id:string;label:string;code:string}>(stmt('SELECT id,label,code FROM category WHERE season_id=? ORDER BY code',season.id)),results=[];for(const cat of cats){const release=await readPublicResult(r.db,season.id,cat.id);if(release)results.push({label:cat.label,code:cat.code,revision:release.revision,updatedAt:release.updatedAt,projection:release.projection})}return c.json({title:season.title,day1:season.event_day1,day2:season.event_day2,results})}catch{return c.json({error:'NOT_FOUND'},404)}});
 return app;
}
