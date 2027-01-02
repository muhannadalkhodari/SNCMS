import {SqliteDatabase} from './db/sqlite.ts';
import {migrate} from '../core/db/migrations.ts';
import {stmt,type Database} from '../core/db/port.ts';
import {AuthService,provisionUser} from '../core/auth/service.ts';
import {sha256} from '../core/auth/crypto.ts';
import {deriveImportKeys} from '../core/registration/crypto.ts';
import type {RegistrationRuntime} from '../core/registration/http.ts';
export const demoForm1Headers=Array.from({length:11},(_,i)=>'synthetic-form1-'+(i+1));
export const demoForm2Headers=Array.from({length:64},(_,i)=>'synthetic-form2-'+(i+1));
/** Trusted initialization of an empty synthetic database. Never call against real records. */
export async function initializeDemo(db:Database,password:string,authority:'LOCAL'|'CLOUD'='LOCAL'){
 const at=new Date().toISOString();
 if((await db.query(stmt('SELECT id FROM season LIMIT 1'))).length)throw Error('DEMO_DATABASE_NOT_EMPTY');
 const user=await provisionUser(db,'demo.registrar',password);
 await db.batch([
  stmt('INSERT INTO season(id,slug,title,status,timezone,age_ref_date,created_at) VALUES(?,?,?,?,?,?,?)','demo-season','demo','Synthetic demo','DRAFT','Asia/Damascus','2027-03-21',at),
  ...['SCHOOL','UNI'].map(code=>stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','demo-'+code,'demo-season',code,code,3,6,code==='SCHOOL'?200:250,'synthetic','synthetic',at)),
  stmt('INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES(?,?,?,?,?,?)','demo-epoch','demo-season',1,authority,'ACTIVE',at),
  stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)','demo-grant',user,'REGISTRATION','demo-season','ACTIVE',at,user)
 ]);
}
export async function demoRegistrationRuntime(db:Database,secret:Uint8Array<ArrayBuffer>):Promise<RegistrationRuntime>{
 const base={seasonId:'demo-season',categoryLabels:{Schools:'SCHOOL',Universities:'UNI'} as const};
 return {db,keys:await deriveImportKeys(secret),form1:{...base,sourceAlias:'demo-form1',headerDigest:await sha256(JSON.stringify(demoForm1Headers))},form2:{...base,sourceAlias:'demo-form2',headerDigest:await sha256(JSON.stringify(demoForm2Headers)),supervisorYes:['Yes'],supervisorNo:['No']},syntheticOnly:true};
}
/** In-memory disposable demo only, never uses real Form IDs. */
export async function createDemoRuntime(password:string){
 const db=new SqliteDatabase(':memory:');
 try{await migrate(db);await initializeDemo(db,password);return {db,authService:new AuthService(db),registration:await demoRegistrationRuntime(db,crypto.getRandomValues(new Uint8Array(32)))}}
 catch(e){db.close();throw e}
}
