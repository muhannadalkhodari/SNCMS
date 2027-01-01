import { SqliteDatabase } from './db/sqlite.ts';
import { migrate } from '../core/db/migrations.ts';
import { provisionUser } from '../core/auth/service.ts';
const path=process.env.SNCMS_DB_PATH,login=process.env.SNCMS_LOGIN;
if(!path||!login||process.stdin.isTTY)throw new Error('Supply configured database path and login, with password from protected stdin');
let input='';
for await(const chunk of process.stdin){input+=String(chunk);if(input.length>258)throw Error('Invalid password input')}
const password=input.replace(/\r?\n$/,'');
const db=new SqliteDatabase(path);
try{
  await migrate(db);
  await provisionUser(db,login,password);
  console.log('Account provisioned (no role assigned).');
}finally{db.close()}
