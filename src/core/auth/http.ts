import { Hono } from 'hono';
import type { AuthService } from './service.ts';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
export interface AuthOptions { service:AuthService; origin:string; secureCookies:boolean }
export function authRoutes(options:AuthOptions){
  const app=new Hono(),cookie=options.secureCookies?'__Host-sncms_session':'sncms_dev_session';
  const expected=new URL(options.origin);
  if(expected.origin!==options.origin||(!options.secureCookies&&!(expected.protocol==='http:'&&['localhost','127.0.0.1'].includes(expected.hostname)))||(options.secureCookies&&expected.protocol!=='https:')) throw new Error('INVALID_AUTH_ORIGIN');
  // Accept only exact configured origins for all mutating browser requests, including login and logout.
  app.use('*',async(c,next)=>{if(c.req.method!=='GET'&&c.req.method!=='HEAD'&&c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);await next();});
  app.post('/login',async c=>{
    if(!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);
    const raw=await c.req.text();if(raw.length>2048)return c.json({error:'INVALID_REQUEST'},400);
    let body:unknown;try{body=JSON.parse(raw)}catch{return c.json({error:'INVALID_REQUEST'},400)}
    if(!body||typeof body!=='object'||!('login' in body)||!('password' in body)||typeof body.login!=='string'||typeof body.password!=='string')return c.json({error:'INVALID_REQUEST'},400);
    const result=await options.service.login(body.login,body.password);
    if(result.kind!=='ok')return c.json({error:result.kind==='throttled'?'TRY_LATER':'INVALID_CREDENTIALS'},result.kind==='throttled'?429:401);
    const old=getCookie(c,cookie);if(old&&old!==result.token)await options.service.revoke(old);
    setCookie(c,cookie,result.token,{httpOnly:true,secure:options.secureCookies,sameSite:'Strict',path:'/',maxAge:8*60*60});
    return c.json({userId:result.principal.userId,login:result.principal.login,expiresAt:result.principal.expiresAt});
  });
  app.get('/me',async c=>{
    const token=getCookie(c,cookie),principal=token?await options.service.authenticate(token):null;
    return principal?c.json({userId:principal.userId,login:principal.login,expiresAt:principal.expiresAt}):c.json({error:'UNAUTHENTICATED'},401);
  });
  app.get('/tasks',async c=>{
    const token=getCookie(c,cookie),principal=token?await options.service.authenticate(token):null;
    if(!principal)return c.json({error:'UNAUTHENTICATED'},401);
    const season=c.req.query('season');if(!season||!/^[A-Za-z0-9_-]{1,80}$/.test(season))return c.json({error:'INVALID_REQUEST'},400);
    const tasks=await options.service.ownTasks(principal,season);
    return c.json({tasks:tasks.map(t=>({id:t.id,kind:t.kind,seasonId:t.season_id,categoryId:t.category_id,revision:t.revision}))});
  });
  app.get('/tasks/:id',async c=>{
    const token=getCookie(c,cookie),principal=token?await options.service.authenticate(token):null;
    if(!principal)return c.json({error:'UNAUTHENTICATED'},401);
    const task=await options.service.ownTask(principal,c.req.param('id'));
    return task?c.json({id:task.id,kind:task.kind,seasonId:task.season_id,categoryId:task.category_id,revision:task.revision}):c.json({error:'NOT_FOUND'},404);
  });
  app.post('/logout',async c=>{
    const token=getCookie(c,cookie);if(token)await options.service.revoke(token);
    deleteCookie(c,cookie,{path:'/',secure:options.secureCookies,httpOnly:true,sameSite:'Strict'});
    return c.body(null,204);
  });
  return app;
}
