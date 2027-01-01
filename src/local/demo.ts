import {SqliteDatabase} from './db/sqlite.ts';
import {migrate} from '../core/db/migrations.ts';
import {stmt} from '../core/db/port.ts';
import {AuthService,provisionUser} from '../core/auth/service.ts';
import {sha256} from '../core/auth/crypto.ts';
import {deriveImportKeys} from '../core/registration/crypto.ts';
import type {RegistrationRuntime} from '../core/registration/http.ts';
export const demoForm1Headers=Array.from({length:11},(_,i)=>'synthetic-form1-'+(i+1));
export const demoForm2Headers=Array.from({length:64},(_,i)=>'synthetic-form2-'+(i+1));
/** In-memory disposable demo only, never uses a persistent DB or real Form IDs. */
export async function createDemoRuntime(password:string){
 const db=new SqliteDatabase(':memory:');const at=new Date().toISOString();
 try{
  await migrate(db,at);
  const user=await provisionUser(db,'demo.registrar',password);
  await db.batch([
    stmt('INSERT INTO season(id,slug,title,status,timezone,age_ref_date,created_at) VALUES(?,?,?,?,?,?,?)','demo-season','demo','Synthetic demo','DRAFT','Asia/Damascus','2027-03-21',at),
    ...['SCHOOL','UNI'].map(code=>stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','demo-'+code,'demo-season',code,code,3,6,code==='SCHOOL'?200:250,'synthetic','synthetic',at)),
    stmt('INSERT INTO authority_epoch(id,season_id,epoch_no,authority,state,started_at) VALUES(?,?,?,?,?,?)','demo-epoch','demo-season',1,'LOCAL','ACTIVE',at),
    stmt('INSERT INTO role_assignment(id,user_id,role_code,season_id,state,created_at,created_by) VALUES(?,?,?,?,?,?,?)','demo-grant',user,'REGISTRATION','demo-season','ACTIVE',at,user)
  ]);
  const base={seasonId:'demo-season',categoryLabels:{Schools:'SCHOOL',Universities:'UNI'} as const};
  const registration:RegistrationRuntime={db,keys:await deriveImportKeys(crypto.getRandomValues(new Uint8Array(32))),form1:{...base,sourceAlias:'demo-form1',headerDigest:await sha256(JSON.stringify(demoForm1Headers))},form2:{...base,sourceAlias:'demo-form2',headerDigest:await sha256(JSON.stringify(demoForm2Headers)),supervisorYes:['Yes'],supervisorNo:['No']},syntheticOnly:true};
  return {db,authService:new AuthService(db),registration};
 }catch(e){db.close();throw e}
}
