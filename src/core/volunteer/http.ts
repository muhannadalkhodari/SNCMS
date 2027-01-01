import {Hono} from 'hono';import {getCookie} from 'hono/cookie';import type {AuthOptions} from '../auth/http.ts';import type {Database} from '../db/port.ts';import type {ImportKeys} from '../registration/crypto.ts';import {stageVolunteer,reviewVolunteer,createShift,assignVolunteer,listVolunteerAdmin,readVolunteerTask,volunteerEvent} from './service.ts';
export function volunteerRoutes(options:AuthOptions,db:Database,keys:ImportKeys,syntheticOnly:true){
 if(syntheticOnly!==true)throw Error('VOLUNTEER_SYNTHETIC_ONLY');const app=new Hono(),cookie=options.secureCookies?'__Host-sncms_session':'sncms_dev_session';
 app.get('/tasks/:id',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);try{return c.json(await readVolunteerTask(db,p,c.req.param('id'),'LOCAL'))}catch{return c.json({error:'NOT_FOUND'},404)}});
 app.post('/:action',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);if(c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);const raw=await c.req.text();if(raw.length>8000)return c.json({error:'INVALID_REQUEST'},400);
 try{const v=JSON.parse(raw) as Record<string,unknown>,action=c.req.param('action'),str=(k:string)=>typeof v[k]==='string';
 if(action==='event'&&str('taskId')&&['CHECKED_IN','COMPLETED'].includes(String(v.kind))&&Number.isSafeInteger(v.expectedRevision))return c.json(await volunteerEvent(db,p,String(v.taskId),v as Parameters<typeof volunteerEvent>[3],'LOCAL'),201);
 if(!str('seasonId')||!str('epochId'))return c.json({error:'INVALID_REQUEST'},400);const s={seasonId:String(v.seasonId),epochId:String(v.epochId)};
 if(action==='list')return c.json(await listVolunteerAdmin(db,p,s,keys,'LOCAL'));
 if(action==='stage'&&['sourceRef','name','phone','availability'].every(str)&&Array.isArray(v.skills)&&v.skills.every(x=>typeof x==='string'))return c.json(await stageVolunteer(db,p,s,v as Parameters<typeof stageVolunteer>[3],keys,'LOCAL'),201);
 if(action==='review'&&str('applicationId')&&str('decision')&&str('reasonCode')&&Number.isSafeInteger(v.expectedRevision)&&(v.userId===undefined||str('userId')))return c.json(await reviewVolunteer(db,p,s,String(v.applicationId),v as Parameters<typeof reviewVolunteer>[4],'LOCAL'),201);
 if(action==='shift'&&['categoryId','label','startsAt','endsAt'].every(str))return c.json(await createShift(db,p,s,v as Parameters<typeof createShift>[3],'LOCAL'),201);
 if(action==='assign'&&['applicationId','shiftId','label'].every(str))return c.json(await assignVolunteer(db,p,s,String(v.applicationId),String(v.shiftId),String(v.label),'LOCAL'),201);
 return c.json({error:'INVALID_REQUEST'},400);
 }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'VOLUNTEER_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 return app;
}
