import {stmt,type Database} from '../db/port.ts';
import {activeSeason} from '../season/active.ts';
import {roundClock,type RoundKind} from './cleanup.ts';
export type DisplayTeam={code:string;name:string;slot:string;score:number|null};
export type DisplayRound={ordinal:number;kind:RoundKind;category:'SCHOOL'|'UNI';hall:number;scheduledAt:string;status:'NEXT'|'LIVE'|'REVIEW'|'RESULT'|'VOID';startedAt:string|null;durationMs:number;announcedAt:string|null;teams:DisplayTeam[]};
export type Hall={number:number;label:string;state:'NEXT'|'LIVE'|'REVIEW'|'RESULT'|'CLOSED'|'EMPTY';round:DisplayRound|null};
type Row={id:string;resource_id:string;ordinal:number;code:'SCHOOL'|'UNI';kind:RoundKind;state:string;starts_at:string;attempt_state:string|null;started_at:string|null;duration_ms:number|null;announced_at:string|null;team_code:string;team_name:string;slot:string;score:number|null};
/** Synthetic runtime only. Public fields are projected explicitly; never serialize rows or IDs. */
export async function displayProjection(db:Database,now=new Date()){
 const season=await activeSeason(db),ms=now.getTime(),serverNow=now.toISOString();
 const fields=await db.query<{id:string;label:string}>(stmt("SELECT id,label FROM venue_resource WHERE season_id=? AND type='FIELD' AND active=1 ORDER BY label,id",season.id));
 const rows=await db.query<Row>(stmt(`SELECT r.id,sl.resource_id,r.ordinal,c.code,r.kind,r.state,sl.starts_at,a.state attempt_state,
 clock.occurred_at started_at,clock.duration_ms,n.announced_at,team.team_code,coalesce(team.final_name,team.initial_name) team_name,rs.slot,score.score
 FROM round r JOIN season_current_rule cr ON cr.season_id=r.season_id
 JOIN category c ON c.id=r.category_id AND c.season_id=r.season_id JOIN round_slot rs ON rs.round_id=r.id AND rs.season_id=r.season_id AND rs.category_id=r.category_id
 JOIN team ON team.id=rs.team_id AND team.season_id=r.season_id AND team.category_id=r.category_id AND team.registration_status='ACCEPTED'
 JOIN schedule_slot sl ON sl.id=r.schedule_slot_id AND sl.season_id=r.season_id JOIN schedule_proposal sp ON sp.id=sl.proposal_id AND sp.season_id=r.season_id AND sp.rule_version_id=cr.rule_version_id
 LEFT JOIN round_attempt a ON a.round_id=r.id AND a.state<>'VOID'
 LEFT JOIN round_timing_event clock ON clock.attempt_id=a.id AND clock.kind='START'
 LEFT JOIN round_approval ap ON ap.attempt_id=a.id AND ap.revision=(SELECT MAX(revision) FROM round_approval WHERE attempt_id=a.id) AND NOT EXISTS(SELECT 1 FROM round_correction_request q WHERE q.attempt_id=a.id AND q.state='OPEN')
 LEFT JOIN round_announcement n ON n.attempt_id=a.id AND n.approval_id=ap.id
 LEFT JOIN round_score_rev score ON score.approval_id=n.approval_id AND score.round_slot_id=rs.id
 WHERE r.season_id=? AND r.state NOT IN('DRAFT','VOID') AND sp.status='APPROVED' AND sl.state='ACTIVE'
 ORDER BY sl.starts_at,r.ordinal,rs.slot LIMIT 10001`,season.id));
 if(rows.length>10000)throw Error('DISPLAY_CAPACITY');
 const byRound=new Map<string,DisplayRound>();
 for(const r of rows){
  const hall=fields.findIndex(f=>f.id===r.resource_id)+1;if(!hall)continue;
  const dur=r.duration_ms??roundClock(r.kind).limitMs;
  const status:DisplayRound['status']=r.attempt_state==='RUNNING'?r.started_at&&ms<Date.parse(r.started_at)+dur?'LIVE':'REVIEW':r.attempt_state==='ENDED'?r.announced_at?'RESULT':'REVIEW':'NEXT';
  let entry=byRound.get(r.id);if(!entry){entry={ordinal:r.ordinal,kind:r.kind,category:r.code,hall,scheduledAt:r.starts_at,status,startedAt:status==='LIVE'?r.started_at:null,durationMs:dur,announcedAt:status==='RESULT'?r.announced_at:null,teams:[]};byRound.set(r.id,entry)}
  entry.teams.push({code:r.team_code,name:r.team_name,slot:r.slot,score:status==='RESULT'&&typeof r.score==='number'?r.score:null});
 }
 const rounds=[...byRound.values()];
 const halls=fields.map((f,i):Hall=>{
  const matches=rounds.filter(r=>r.hall===i+1);
  // Only an actual active start can yield LIVE. Time scheduled never changes a NEXT.
  const running=matches.find(r=>r.status==='LIVE'),review=matches.find(r=>r.status==='REVIEW');
  const result=matches.filter(r=>r.status==='RESULT'&&r.announcedAt&&ms-Date.parse(r.announcedAt)<180_000).sort((a,b)=>Date.parse(b.announcedAt!)-Date.parse(a.announcedAt!))[0];
  const round=running??review??result??matches.find(r=>r.status==='NEXT')??null;
  return {number:i+1,label:f.label,state:round?.status==='VOID'?'EMPTY':round?.status??(matches.length?'CLOSED':'EMPTY'),round};
 });
 const board=rounds.filter(r=>r.status==='LIVE'||r.status==='REVIEW'||r.status==='NEXT'&&Date.parse(r.scheduledAt)<=ms+3600_000||r.status==='RESULT'&&r.announcedAt&&ms-Date.parse(r.announcedAt)<600_000);
 return {season:season.title,serverNow,halls,board};
}
