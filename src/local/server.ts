import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPaperOriginals} from './paper-files.ts';
import {paperRoutes,type PaperRuntime} from '../core/paper/http.ts';
import {seedProductDemo} from './product-demo.ts';
import type {ProductRuntime} from '../core/product/http.ts';
import type {EvaluationRuntime} from '../core/evaluation/http.ts';
import { serve } from '@hono/node-server';
import { createApp } from '../core/app.ts';
import { SqliteDatabase } from './db/sqlite.ts';
import { migrate } from '../core/db/migrations.ts';
import { AuthService } from '../core/auth/service.ts';
import {createDemoRuntime} from './demo.ts';
import {seedSyntheticRound} from './robotics-demo.ts';
import type {RoboticsRuntime} from '../core/robotics/http.ts';
const port=Number(process.env.PORT??'8787');
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid port');
const path=process.env.SNCMS_DB_PATH,origin=process.env.SNCMS_AUTH_ORIGIN;
const demo=process.env.SNCMS_SYNTHETIC_DEMO==='1';
let paper:PaperRuntime|undefined,product:ProductRuntime|undefined,auth,registration,robotics:RoboticsRuntime|undefined,evaluation:EvaluationRuntime|undefined;
if(demo){
  if(path||!origin||!process.env.SNCMS_DEMO_PASSWORD)throw new Error('Synthetic demo requires no persistent DB, origin and protected demo password');
  const runtime=await createDemoRuntime(process.env.SNCMS_DEMO_PASSWORD);
  auth={service:runtime.authService,origin,secureCookies:origin.startsWith('https:')};registration=runtime.registration;evaluation={db:runtime.db,authority:'LOCAL',syntheticOnly:true};
  if(process.env.SNCMS_PRODUCT_DEMO==='1'){await seedProductDemo(runtime.db,process.env.SNCMS_DEMO_PASSWORD,new Date(),runtime.registration.keys);robotics={db:runtime.db,authority:'LOCAL',syntheticOnly:true,requireReadiness:true};product={db:runtime.db,authority:'LOCAL',syntheticOnly:true,registrationKeys:runtime.registration.keys};paper={db:runtime.db,authority:'LOCAL',syntheticOnly:true,productMode:true,key:await crypto.subtle.generateKey({name:'HMAC',hash:'SHA-256'},false,['sign','verify']),originals:createPaperOriginals(mkdtempSync(join(tmpdir(),'sncms-demo-paper-')),crypto.getRandomValues(new Uint8Array(32)))};}
  else if(process.env.SNCMS_ROBOTICS_DEMO==='1'){await seedSyntheticRound(runtime.db,process.env.SNCMS_DEMO_PASSWORD);robotics={db:runtime.db,authority:'LOCAL',syntheticOnly:true};}
}else if(Boolean(path)!==Boolean(origin))throw new Error('DB path and auth origin must both be configured');
else if(path&&origin){
  const db=new SqliteDatabase(path);
  await migrate(db); // exclusive startup; not an HTTP endpoint
  auth={service:new AuthService(db),origin,secureCookies:origin.startsWith('https:')};
}
// Loopback-only development server. LAN service/TLS needs later acceptance checks.
const app=createApp({mode:'local',version:'0.1.0',...(auth?{auth}:{}),...(product?{product}:{}),...(registration?{registration}:{}),...(robotics?{robotics}:{}),...(evaluation?{evaluation}:{})});
if(paper&&auth)app.route('/api/v1/paper',paperRoutes(auth,paper));
serve({fetch:app.fetch,hostname:'127.0.0.1',port},info=>console.log('SNCMS local test server on 127.0.0.1:'+info.port));
