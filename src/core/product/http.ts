import {productTeamDetail} from './team-detail.ts';
import {checkinTeams,checkinDetail,changeCheckin,changeOriginal,inspectionDetail,changeInspection} from './operations.ts';
import type {ImportKeys} from '../registration/crypto.ts';
import {createStaffAccount,changeStaffRole,assignableSeasonRoles} from './accounts.ts';
import {Hono} from 'hono';
import {getCookie} from 'hono/cookie';
import {stmt,type Database} from '../db/port.ts';
import type {AuthOptions} from '../auth/http.ts';
import {activeSeason} from '../season/active.ts';
import {visibleTask,permits} from '../access/policy.ts';
import type {Principal} from '../auth/service.ts';
type Scope={id:string;code:string;label:string};
const roleNames:Record<string,string>={SYSTEM_ADMIN:'مسؤول النظام',SEASON_ADMIN:'مدير الموسم',REGISTRATION:'التسجيل',FINANCE:'الرسوم',SCHEDULER:'الجدولة',RECEPTION:'الاستقبال',DELIVERY:'التسليم',INSPECTOR:'الفحص',ROBOTICS_JUDGE:'حكم الروبوتيك',STATION:'المحطة',RESEARCH_JUDGE:'حكم البحث',SOCIAL_JUDGE:'حكم التواصل',COMPETITION_CHIEF:'رئيس الحكام',APPEALS_DESK:'الاعتراضات',PAPER_REVIEWER:'المراجعة الورقية',RESULTS:'النتائج',PUBLISHER:'النشر',VOLUNTEER:'متطوع',TEAM_REP:'ممثل الفريق'};
export interface ProductRuntime{db:Database;authority:'LOCAL'|'CLOUD';syntheticOnly:true;registrationKeys?:ImportKeys}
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
 app.use('*',async(c,next)=>{const token=getCookie(c,cookie),p=token?await auth.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);await next()});
 async function principal(token:string|undefined){return token?(await auth.service.authenticate(token))!:null!}
 app.get('/context',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  try{const v=await context(p);return c.json({season:{title:v.season.title,id:v.season.id,epochId:v.season.epoch_id,timezone:v.season.timezone,authority:v.season.authority},categories:v.categories,assignableRoles:v.manager?assignableSeasonRoles.map(code=>({code,label:roleNames[code]})):[],roles:[...new Set(v.grants.map(g=>g.role_code))].map(code=>({code,label:roleNames[code]??code})),access:{teams:v.teamCategories.some(x=>x.read),schedule:v.teamCategories.some(x=>x.schedule),personnel:v.manager||v.systemAdmin,archive:v.manager,accounts:v.manager||v.systemAdmin,checkin:v.manager||v.grants.some(g=>g.role_code==='RECEPTION')}})}catch{return c.json({error:'ACTIVE_SEASON_REQUIRED'},409)}
 });
 app.get('/tasks',async c=>{
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
  try{const {season}=await context(p),kind=c.req.query('kind')??'',candidates=await r.db.query<{id:string}>(stmt("SELECT id FROM scoped_task WHERE season_id=? AND assigned_user_id=? AND state='ACTIVE' AND (?='' OR kind=?) ORDER BY id LIMIT 501",season.id,p.userId,kind,kind));if(candidates.length>500)return c.json({error:'FILTER_REQUIRED'},409);const tasks=(await Promise.all(candidates.map(t=>visibleTask(r.db,p,t.id)))).filter(t=>t!==null);const details=[];
  for(const t of tasks){
   const match=(await r.db.query(stmt(`SELECT r.ordinal,sl.starts_at,vr.label arena,r.state,c.code category,
   (SELECT group_concat(coalesce(tt.final_name,tt.initial_name),' / ') FROM round_slot rs JOIN team tt ON tt.id=rs.team_id WHERE rs.round_id=r.id) teams,
   a.state attempt
   FROM round_task_link l JOIN round r ON r.id=l.round_id JOIN category c ON c.id=r.category_id JOIN schedule_slot sl ON sl.id=r.schedule_slot_id JOIN venue_resource vr ON vr.id=sl.resource_id LEFT JOIN round_attempt a ON a.round_id=r.id AND a.state<>'VOID' WHERE l.task_id=?`,t.id)))[0];
   const evaluation=(await r.db.query(stmt(`SELECT a.department,a.component,t.team_code,coalesce(t.final_name,t.initial_name) team_name,c.code category
   FROM (SELECT task_id,department,component,team_id,season_id,category_id FROM evaluation_assignment UNION ALL SELECT task_id,department,component,team_id,season_id,category_id FROM evaluation_chief_scope) a JOIN team t ON t.id=a.team_id AND t.season_id=a.season_id JOIN category c ON c.id=a.category_id WHERE a.task_id=?`,t.id)))[0];
   const inspection=(await r.db.query(stmt('SELECT coalesce(team.final_name,team.initial_name) team_name,team.team_code,c.code category FROM inspection_assignment a JOIN team ON team.id=a.team_id JOIN category c ON c.id=a.category_id WHERE a.task_id=?',t.id)))[0];
   details.push({id:t.id,kind:t.kind,revision:t.revision,match:match??null,evaluation:evaluation??null,inspection:inspection??null});
  }
  return c.json({tasks:details})}catch{return c.json({error:'ACTIVE_SEASON_REQUIRED'},409)}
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
  const p=await principal(getCookie(c,cookie));if(!p)return c.json({error:'UNAUTHENTICATED'},401);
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
  // Only historical season metadata, not participants, contact details or private work.
  return c.json({seasons:await r.db.query(stmt("SELECT slug,title,event_day1,event_day2 FROM season WHERE status='ARCHIVED' ORDER BY event_day1 DESC LIMIT 50"))});
 });
 return app;
}
