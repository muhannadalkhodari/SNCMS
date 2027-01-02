import {regularRankingInputs,resolveTieBreaks} from './tie-breaks.ts';
import {roundPrerequisites} from '../operations/inspection.ts';
import {sha256} from '../auth/crypto.ts';
import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {auditInsert} from '../access/audit.ts';
import {permits} from '../access/policy.ts';
import {roundClock,type RoundKind} from './cleanup.ts';
type TimerKind='START'|'END';
type Context={id:string;round_id:string;season_id:string;category_id:string;epoch_id:string;rule_version_id:string;state:string;revision:number;kind:RoundKind;resource_id:string;role:string};
type Event={occurred_at:string;duration_ms:number};
export async function clockEvents(db:Database,attemptId:string){
 const rows=await db.query<Event&{kind:TimerKind}>(stmt('SELECT kind,occurred_at,duration_ms FROM round_timing_event WHERE attempt_id=?',attemptId));
 const start=rows.find(v=>v.kind==='START'),end=rows.find(v=>v.kind==='END');
 return {startedAt:start?.occurred_at??null,endedAt:end?.occurred_at??null,durationMs:start?.duration_ms??null};
}
const predicate=`FROM round_judge_assignment j JOIN round_attempt a ON a.id=j.attempt_id AND a.season_id=j.season_id AND a.category_id=j.category_id
 JOIN round r ON r.id=a.round_id AND r.season_id=a.season_id AND r.category_id=a.category_id
 JOIN schedule_slot sl ON sl.id=r.schedule_slot_id AND sl.season_id=r.season_id
 JOIN schedule_proposal sp ON sp.id=sl.proposal_id AND sp.season_id=r.season_id AND sp.rule_version_id=a.rule_version_id
 JOIN season s ON s.id=a.season_id AND s.status='ACTIVE'
 JOIN season_current_rule cr ON cr.season_id=a.season_id AND cr.rule_version_id=a.rule_version_id
 JOIN authority_epoch e ON e.id=a.epoch_id AND e.season_id=a.season_id
 JOIN scoped_task t ON t.id=j.task_id AND t.assigned_user_id=j.user_id AND t.state='ACTIVE' AND t.kind='ROBOTICS'
 JOIN role_assignment ra ON ra.task_id=j.task_id AND ra.user_id=j.user_id AND ra.season_id=j.season_id AND ra.category_id=j.category_id
 JOIN session ss ON ss.id=? AND ss.user_id=j.user_id JOIN user_account u ON u.id=j.user_id
 WHERE j.task_id=? AND j.user_id=? AND j.state='ACTIVE' AND e.state='ACTIVE' AND e.authority=?
 AND ra.role_code='ROBOTICS_JUDGE' AND ra.state='ACTIVE' AND (ra.valid_until IS NULL OR ra.valid_until>?)
 AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE' AND sl.state='ACTIVE' AND sp.status='APPROVED'`;
/** No schedule time appears in the START condition. Every transition is a manual, scoped write. */
export async function transitionRound(db:Database,p:Principal,taskId:string,attemptId:string,kind:TimerKind,authority:'LOCAL'|'CLOUD',now=new Date(),requireReadiness=false){
 const at=now.toISOString(),args=[p.sessionId,taskId,p.userId,authority,at,at];
 const a=(await db.query<Context>(stmt('SELECT a.id,a.round_id,a.season_id,a.category_id,a.epoch_id,a.rule_version_id,a.state,a.revision,r.kind,sl.resource_id,j.role '+predicate+' AND a.id=?',...args,attemptId)))[0];
 if(!a||!await permits(db,p,'robotics.submit',{seasonId:a.season_id,categoryId:a.category_id,taskId},now))throw Error('NOT_FOUND');
 const clock=await clockEvents(db,a.id),duration=roundClock(a.kind).limitMs;
 // Readback for a repeated request; no second timing event or modified clock.
 if((kind==='START'&&clock.startedAt)||(kind==='END'&&clock.endedAt))return {...clock,serverNow:at,replayed:true,state:a.state};
 const start=kind==='START';
 if(start&&a.state!=='PLANNED'||!start&&(a.state!=='RUNNING'||!clock.startedAt||now.getTime()<Date.parse(clock.startedAt)+duration))throw Error('ROUND_NOT_READY');
 let readinessCount:number|null=null;
 if(start&&requireReadiness){
  const meta=(await db.query<{config_json:string;timezone:string;event_day1:string|null;event_day2:string|null}>(stmt('SELECT rv.config_json,s.timezone,s.event_day1,s.event_day2 FROM rule_version rv JOIN season s ON s.id=rv.season_id WHERE rv.id=? AND s.id=?',a.rule_version_id,a.season_id)))[0];
  if(!meta)throw Error('ROUND_PREREQUISITES');
  const dayString=new Intl.DateTimeFormat('sv-SE',{timeZone:meta.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now),day=dayString===meta.event_day1?1:dayString===meta.event_day2?2:null;
  if(!day)throw Error('ROUND_PREREQUISITES');
  readinessCount=(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',a.season_id)))[0]!.n;
  const digest=await sha256(meta.config_json),teams=await db.query<{team_id:string}>(stmt('SELECT team_id FROM round_slot WHERE round_id=? AND season_id=?',a.round_id,a.season_id));
  if(!teams.length||!(await Promise.all(teams.map(t=>roundPrerequisites(db,t.team_id,day,digest)))).every(t=>t.eligible))throw Error('ROUND_PREREQUISITES');
 }
 if(start&&a.kind==='TIE_BREAK'){
  const meta=(await db.query<{id:string;code:'SCHOOL'|'UNI'}>(stmt("SELECT b.id,c.code FROM tie_break_entry en JOIN tie_break_batch b ON b.id=en.batch_id JOIN category c ON c.id=b.category_id JOIN tie_break_draw t ON t.batch_id=b.id JOIN round_attempt x ON x.round_id=en.round_id JOIN draw d ON d.id=x.draw_id AND d.positions_digest=t.positions_digest WHERE en.round_id=? AND x.id=?",a.round_id,a.id)))[0];
  if(!meta)throw Error('TIE_BREAK_GROUP_REQUIRED');
  readinessCount??=(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',a.season_id)))[0]!.n;
  const s={seasonId:a.season_id,categoryId:a.category_id,ruleVersionId:a.rule_version_id,epochId:a.epoch_id},resolved=await resolveTieBreaks(db,s,meta.code,await regularRankingInputs(db,s));if(!resolved.candidates.some(x=>x.batchId===meta.id&&x.state==='IN_PROGRESS'))throw Error('ROUND_PREREQUISITES');
 }
 // Each arena must finish the prior review/result display first. Other arenas remain independent.
 const arenaIdle=`NOT EXISTS(SELECT 1 FROM round other JOIN schedule_slot os ON os.id=other.schedule_slot_id JOIN round_attempt oa ON oa.round_id=other.id AND oa.state<>'VOID'
  WHERE other.season_id=a.season_id AND os.resource_id=sl.resource_id AND oa.id<>a.id AND os.state='ACTIVE'
  AND (oa.state='RUNNING' OR (oa.state='ENDED' AND (NOT EXISTS(SELECT 1 FROM round_announcement n WHERE n.attempt_id=oa.id AND n.revision=(SELECT MAX(revision) FROM round_approval WHERE attempt_id=oa.id))
    OR EXISTS(SELECT 1 FROM round_announcement n WHERE n.attempt_id=oa.id AND n.announced_at>?)))) )`;
 const condition=start?`a.state='PLANNED' AND r.state IN('PLANNED','READY') AND a.judges_mode IN('SINGLE','DUAL') AND NOT EXISTS(SELECT 1 FROM round_timing_event WHERE attempt_id=a.id AND kind='START') AND ${arenaIdle}`:
 `a.state='RUNNING' AND EXISTS(SELECT 1 FROM round_timing_event ev WHERE ev.attempt_id=a.id AND ev.kind='START' AND ev.occurred_at<=?) AND NOT EXISTS(SELECT 1 FROM round_timing_event WHERE attempt_id=a.id AND kind='END')`;
 const relative=new Date(now.getTime()-(start?180_000:duration)).toISOString(),g=crypto.randomUUID(),state=start?'RUNNING':'ENDED';
 try{await db.batch([
  stmt('INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 '+predicate+' AND a.id=? AND a.revision=? AND '+condition+' AND (? IS NULL OR (SELECT COUNT(*) FROM audit_event WHERE season_id=a.season_id)=?)) THEN 1 ELSE 0 END',g,...args,a.id,a.revision,relative,readinessCount,readinessCount),
  stmt('INSERT INTO round_timing_event VALUES(?,?,?,?,?,?,?)',crypto.randomUUID(),a.id,a.epoch_id,p.userId,kind,at,duration),
  stmt('UPDATE round_attempt SET state=?,revision=revision+1 WHERE id=?',state,a.id),stmt('UPDATE round SET state=? WHERE id=?',state,a.round_id),
  await auditInsert({seasonId:a.season_id,epochId:a.epoch_id,actorId:p.userId,action:'ROUND_'+kind,targetKind:'ROUND_ATTEMPT',targetId:a.id,priorRevision:a.revision,newRevision:a.revision+1,reasonCode:'JUDGE_MANUAL_COMMAND',at}),
  stmt('DELETE FROM write_guard WHERE id=?',g)
 ])}catch{throw Error('ROUND_NOT_READY')}
 return {...await clockEvents(db,a.id),serverNow:at,replayed:false,state};
}
