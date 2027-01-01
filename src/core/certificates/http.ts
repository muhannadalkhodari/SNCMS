import {Hono} from 'hono';import {getCookie} from 'hono/cookie';import type {AuthOptions} from '../auth/http.ts';import type {Database} from '../db/port.ts';import type {ImportKeys} from '../registration/crypto.ts';import {stageCertificates,approveCertificates,exportCertificates,operationalReport} from './service.ts';
export function certificateRoutes(options:AuthOptions,db:Database,keys:{roster:ImportKeys;volunteer?:ImportKeys},syntheticOnly:true){
 if(syntheticOnly!==true)throw Error('CERTIFICATE_SYNTHETIC_ONLY');const app=new Hono(),cookie=options.secureCookies?'__Host-sncms_session':'sncms_dev_session';
 app.post('/:action',async c=>{const token=getCookie(c,cookie),p=token?await options.service.authenticate(token):null;if(!p)return c.json({error:'UNAUTHENTICATED'},401);if(c.req.header('Origin')!==options.origin)return c.json({error:'FORBIDDEN'},403);if(!c.req.header('Content-Type')?.startsWith('application/json'))return c.json({error:'INVALID_REQUEST'},400);const raw=await c.req.text();if(raw.length>3000)return c.json({error:'INVALID_REQUEST'},400);
 try{const v=JSON.parse(raw) as Record<string,unknown>,act=c.req.param('action'),str=(k:string)=>typeof v[k]==='string'&&String(v[k]).length<=100;
  if(act==='approve'&&str('batchId')&&str('privacyRef')&&v.explicitPrivateDistribution===true)return c.json(await approveCertificates(db,p,String(v.batchId),String(v.privacyRef),true,keys,'LOCAL'),201);
  if(act==='export'&&str('batchId'))return c.json(await exportCertificates(db,p,String(v.batchId),keys,'LOCAL'));
  if(!['seasonId','categoryId','epochId'].every(str))return c.json({error:'INVALID_REQUEST'},400);const s={seasonId:String(v.seasonId),categoryId:String(v.categoryId),epochId:String(v.epochId)};
  if(act==='stage'&&str('approvalId')&&['PARTICIPATION','AWARDS','VOLUNTEER'].includes(String(v.kind)))return c.json(await stageCertificates(db,p,s,String(v.approvalId),v.kind as Parameters<typeof stageCertificates>[4],keys,'LOCAL'),201);
  if(act==='report')return c.json(await operationalReport(db,p,s,'LOCAL'));
  return c.json({error:'INVALID_REQUEST'},400);
 }catch(e){return c.json({error:e instanceof Error&&e.message==='NOT_FOUND'?'NOT_FOUND':'CERTIFICATE_REVIEW_REQUIRED'},e instanceof Error&&e.message==='NOT_FOUND'?404:409)}});
 return app;
}
