import {paperRoutes} from '../core/paper/http.ts';
import {initializeDemo,demoRegistrationRuntime} from './demo.ts';
import {seedProductDemo} from './product-demo.ts';
import {certificateRoutes} from '../core/certificates/http.ts';
import {volunteerRoutes} from '../core/volunteer/http.ts';import {deriveImportKeys} from '../core/registration/crypto.ts';
import {createPaperOriginals} from './paper-files.ts';
import {startBackupSchedule} from './db/backup.ts';
import {createProductRecovery} from './db/product-recovery.ts';
import {serve} from '@hono/node-server';
import {createServer} from 'node:https';
import {readFileSync,existsSync,mkdirSync,openSync,closeSync,unlinkSync,writeFileSync,lstatSync} from 'node:fs';
import {resolve,join,dirname,extname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,X509Certificate} from 'node:crypto';
import {SqliteDatabase} from './db/sqlite.ts';
import {migrate} from '../core/db/migrations.ts';
import {AuthService} from '../core/auth/service.ts';
import {stmt} from '../core/db/port.ts';
import {createApp} from '../core/app.ts';
import {seedSyntheticRound} from './robotics-demo.ts';
type Manifest={version:string;files:Record<string,string>};
const mime:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.json':'application/json'};
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
function loadAssets(root:string){
 const raw=readFileSync(join(root,'manifest.json'),'utf8'),m=JSON.parse(raw) as Manifest;
 if(m.version!=='0.1.0'||!m.files['index.html']||Object.keys(m.files).length>2000)throw Error('ASSET_MANIFEST_INVALID');
 const files=new Map<string,{data:Buffer;type:string}>();
 for(const [name,digest] of Object.entries(m.files)){
  if(!/^(index\.html|sw\.js|assets\/[A-Za-z0-9_.-]+)$/.test(name))throw Error('ASSET_PATH_INVALID');
  const path=join(root,'web',name),st=lstatSync(path);if(!st.isFile()||st.isSymbolicLink())throw Error('ASSET_PATH_INVALID');
  const bytes=readFileSync(path);if(hash(bytes)!==digest)throw Error('ASSET_INTEGRITY');
  const type=mime[extname(name)];if(!type)throw Error('ASSET_TYPE');files.set('/'+name,{data:bytes,type});
 }
 return files;
}
export type OfflineConfig={root:string;dataDir:string;origin:string;bind:string;certPath:string;keyPath:string;initialDemoPassword?:string;productDemo?:boolean;backupDir?:string;backupKeyPath?:string;paperDir?:string;paperKeyPath?:string;volunteerKeyPath?:string;registrationKeyPath?:string;syntheticOnly:true};
export async function startOffline(config:OfflineConfig){
 if(config.syntheticOnly!==true)throw Error('FIELD_ACCEPTANCE_REQUIRED');
 const origin=new URL(config.origin);if(origin.protocol!=='https:'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password||origin.origin!==config.origin)throw Error('TLS_ORIGIN_REQUIRED');
 const port=Number(origin.port||443);if(!Number.isInteger(port)||port<1||port>65535)throw Error('PORT_INVALID');
 const cert=readFileSync(config.certPath),key=readFileSync(config.keyPath),x509=new X509Certificate(cert),hostname=origin.hostname.replace(/^\[|\]$/g,'');
 if(Date.now()<Date.parse(x509.validFrom)||Date.now()>Date.parse(x509.validTo)||!(hostname.match(/^[0-9.:]+$/)?x509.checkIP(hostname):x509.checkHost(hostname)))throw Error('TLS_CERTIFICATE_HOST_OR_VALIDITY');
 const assets=loadAssets(config.root),dir=resolve(config.dataDir);mkdirSync(dir,{recursive:true,mode:0o700});
 const marker=join(dir,'SYNTHETIC_ONLY'),productMarker=join(dir,'PRODUCT_DEMO'),dbPath=join(dir,'sncms.sqlite'),lock=join(dir,'server.lock'),existingDb=existsSync(dbPath);
 if(existsSync(dbPath)&&Boolean(config.productDemo)!==existsSync(productMarker))throw Error('REFUSE_MIXED_DEMO_DATABASE');
 if(existsSync(dbPath)&&(!existsSync(marker)||readFileSync(marker,'utf8')!=='SNCMS SYNTHETIC ONLY\n'))throw Error('REFUSE_UNMARKED_DATABASE');
 const fd=openSync(lock,'wx',0o600);writeFileSync(fd,String(process.pid));closeSync(fd);
 let db:SqliteDatabase|undefined,schedule:ReturnType<typeof startBackupSchedule>|undefined;
 try{
  if(!existsSync(marker))writeFileSync(marker,'SNCMS SYNTHETIC ONLY\n',{flag:'wx',mode:0o600});
  db=new SqliteDatabase(dbPath);await migrate(db);
  const productSecretPath=join(dir,'product-registration-key');
  if(config.productDemo&&!existsSync(productSecretPath)){if(existingDb)throw Error('PRODUCT_KEY_REQUIRED_FOR_EXISTING_DB');writeFileSync(productSecretPath,crypto.getRandomValues(new Uint8Array(32)),{flag:'wx',mode:0o600})}
  const productRegistration=config.productDemo?await demoRegistrationRuntime(db,Uint8Array.from(readFileSync(productSecretPath))):undefined;
  const users=(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM user_account')))[0]!.n;
  if(!users){if(!config.initialDemoPassword||config.initialDemoPassword.length<16)throw Error('INITIAL_DEMO_PASSWORD_REQUIRED');if(config.productDemo){await initializeDemo(db,config.initialDemoPassword);await seedProductDemo(db,config.initialDemoPassword,new Date(),productRegistration?.keys);writeFileSync(productMarker,'SNCMS PRODUCT DEMO\n',{flag:'wx',mode:0o600})}else await seedSyntheticRound(db,config.initialDemoPassword);}
  if(Boolean(config.backupDir)!==Boolean(config.backupKeyPath))throw Error('BACKUP_CONFIG_REQUIRED');
  if(Boolean(config.paperDir)!==Boolean(config.paperKeyPath))throw Error('PAPER_CONFIG_REQUIRED');
  const paperMaster=config.paperKeyPath?readFileSync(config.paperKeyPath):config.productDemo?readFileSync(productSecretPath):null;if(paperMaster&&paperMaster.length!==32)throw Error('PAPER_KEY_SIZE');
  const derivePaper=(label:string)=>createHash('sha256').update(label).update(paperMaster!).digest();
  const paperDir=config.paperDir??(config.productDemo?join(config.dataDir,'paper-originals'):undefined);
  const paper=paperDir&&paperMaster?{db,authority:'LOCAL' as const,syntheticOnly:true as const,productMode:!!config.productDemo,key:await crypto.subtle.importKey('raw',derivePaper('SNCMS-PAPER-QR') as Uint8Array<ArrayBuffer>,{name:'HMAC',hash:'SHA-256'},false,['sign','verify']),originals:createPaperOriginals(paperDir,derivePaper('SNCMS-PAPER-ORIGINAL'))}:undefined;
  if(config.backupDir&&config.backupKeyPath){const backupKey=readFileSync(config.backupKeyPath),database=db,backupDir=config.backupDir;
   const factory=config.productDemo&&paperDir&&paperMaster?()=>createProductRecovery(database,backupDir,backupKey,{registration:readFileSync(productSecretPath),paper:paperMaster},paperDir):undefined;
   schedule=startBackupSchedule(database,backupDir,backupKey,180_000,result=>{console.log(result.ok?'Encrypted local backup completed':'Encrypted local backup FAILED');},factory);}
  const authOptions={service:new AuthService(db),origin:origin.origin,secureCookies:true};
  const app=createApp({mode:'local',version:'0.1.0',auth:authOptions,...(productRegistration?{product:{db,authority:'LOCAL' as const,syntheticOnly:true as const,registrationKeys:productRegistration.keys},registration:productRegistration}:{}),robotics:{db,authority:'LOCAL',syntheticOnly:true,requireReadiness:!!config.productDemo},evaluation:{db,authority:'LOCAL',syntheticOnly:true}});if(paper)app.route('/api/v1/paper',paperRoutes(authOptions,paper));const volunteerKeys=config.volunteerKeyPath?await deriveImportKeys(readFileSync(config.volunteerKeyPath)):undefined;if(volunteerKeys)app.route('/api/v1/volunteer',volunteerRoutes(authOptions,db,volunteerKeys,true));if(config.registrationKeyPath)app.route('/api/v1/certificates',certificateRoutes(authOptions,db,{roster:await deriveImportKeys(readFileSync(config.registrationKeyPath)),...(volunteerKeys?{volunteer:volunteerKeys}:{})},true));
  const fetch=async(request:Request)=>{
   const url=new URL(request.url);if(url.host!==origin.host)return new Response('Invalid host',{status:421});
   if(url.pathname.startsWith('/api/'))return app.fetch(request);
   if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405});
   const paths=['/','/admin','/judge','/desk','/field','/results','/arena','/display/arena','/display/schedule','/display/results','/offline','/paper','/volunteers','/skills','/certificates'];
   const asset=assets.get(paths.includes(url.pathname)?'/index.html':url.pathname);if(!asset)return new Response('Not found',{status:404});
   return new Response(request.method==='HEAD'?null:asset.data as Uint8Array<ArrayBuffer>,{headers:{'Content-Type':asset.type,'Cache-Control':url.pathname.startsWith('/assets/')?'public, max-age=31536000, immutable':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"}});
  };
  const server=await new Promise<ReturnType<typeof serve>>((resolveServer,reject)=>{const srv=serve({fetch,hostname:config.bind,port,createServer,serverOptions:{cert,key,minVersion:'TLSv1.2'}},()=>resolveServer(srv));srv.once('error',reject)});
  let closed=false;return {server,db,close:async()=>{if(closed)return;closed=true;await new Promise<void>((resolveClose,reject)=>server.close(err=>err?reject(err):resolveClose()));await schedule?.stop();db!.close();unlinkSync(lock)}};
 }catch(error){await schedule?.stop();db?.close();unlinkSync(lock);throw error}
}
if(process.argv[1]&&basename(process.argv[1])==='server.mjs'){
 const env=process.env,required=(k:string)=>{const value=env[k];if(!value)throw Error('Missing '+k);return value};
 if(env.SNCMS_OFFLINE_SYNTHETIC!=='1')throw Error('Only synthetic mode until field acceptance');
 const runtime=await startOffline({root:dirname(fileURLToPath(import.meta.url)),dataDir:required('SNCMS_DATA_DIR'),origin:required('SNCMS_ORIGIN'),bind:env.SNCMS_BIND??'127.0.0.1',certPath:required('SNCMS_TLS_CERT'),keyPath:required('SNCMS_TLS_KEY'),...(env.SNCMS_DEMO_PASSWORD?{initialDemoPassword:env.SNCMS_DEMO_PASSWORD}:{}),...(env.SNCMS_OFFLINE_PRODUCT==='1'?{productDemo:true}:{}),...(env.SNCMS_BACKUP_DIR?{backupDir:env.SNCMS_BACKUP_DIR}:{}),...(env.SNCMS_BACKUP_KEY_FILE?{backupKeyPath:env.SNCMS_BACKUP_KEY_FILE}:{}),...(env.SNCMS_PAPER_DIR?{paperDir:env.SNCMS_PAPER_DIR}:{}),...(env.SNCMS_PAPER_KEY_FILE?{paperKeyPath:env.SNCMS_PAPER_KEY_FILE}:{}),...(env.SNCMS_VOLUNTEER_KEY_FILE?{volunteerKeyPath:env.SNCMS_VOLUNTEER_KEY_FILE}:{}),...(env.SNCMS_REGISTRATION_KEY_FILE?{registrationKeyPath:env.SNCMS_REGISTRATION_KEY_FILE}:{}),syntheticOnly:true});
 console.log('SNCMS synthetic local server ready');for(const event of ['SIGTERM','SIGINT'] as const)process.once(event,()=>{void runtime.close().then(()=>process.exit(0))});
}
