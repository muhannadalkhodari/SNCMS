import {stmt,type Database} from '../db/port.ts';
import {localToUtc} from './deadlines.ts';
/** Trusted maintenance specification. Unknown event date remains null; never invent day-one cutoff.
 * Approved milestones cannot be changed in place; new policy versions preserve the original. */
export async function addMilestone(db:Database,input:{seasonId:string;categoryId:string|null;ruleVersionId:string;kind:string;localWallTime:string|null;dayRelative:string|null},now=new Date().toISOString()){
 if(!/^[A-Z][A-Z0-9_]{1,63}$/.test(input.kind)||input.dayRelative!==null&&!/^[A-Z][A-Z0-9_]{1,63}$/.test(input.dayRelative))throw Error('INVALID_MILESTONE');
 const s=(await db.query<{timezone:string}>(stmt('SELECT timezone FROM season WHERE id=?',input.seasonId)))[0];if(!s)throw Error('NOT_FOUND');
 const at=input.localWallTime===null?null:localToUtc(input.localWallTime,s.timezone),id=crypto.randomUUID();
 await db.batch([stmt('INSERT INTO milestone(id,season_id,category_id,kind,at_utc,day_relative,rule_version_id,created_at) VALUES(?,?,?,?,?,?,?,?)',id,input.seasonId,input.categoryId,input.kind,at,input.dayRelative,input.ruleVersionId,now)]);
 return {id,atUtc:at};
}
