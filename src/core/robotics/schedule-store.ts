import {stmt,type Database,type Statement} from '../db/port.ts';
import {sha256} from '../auth/crypto.ts';
import {validateSchedule,type ScheduleProposal,type Busy} from './scheduling.ts';
/** Trusted draft persistence, not schedule approval or a round start. */
export async function storeDraftSchedule(db:Database,seasonId:string,ruleVersionId:string,proposal:ScheduleProposal,busy:readonly Busy[],minimumRestMs:number,now=new Date().toISOString()){
 const issues=validateSchedule(proposal.matches,busy,minimumRestMs);
 if(issues.length)throw Error('SCHEDULE_CONFLICT');
 const approved=await db.query(stmt("SELECT id FROM rule_version WHERE id=? AND season_id=? AND approval_status='APPROVED'",ruleVersionId,seasonId));if(!approved.length)throw Error('RULE_VERSION_REQUIRED');
 const id=crypto.randomUUID(),digest=await sha256(JSON.stringify({proposal,busy,minimumRestMs})),state=proposal.unresolved.length||proposal.unpairedTeams.length?'REVIEW_REQUIRED':'DRAFT';
 const rows:Statement[]=[stmt('INSERT INTO schedule_proposal(id,season_id,rule_version_id,seed,input_digest,status,created_at) VALUES(?,?,?,?,?,?,?)',id,seasonId,ruleVersionId,proposal.seed,digest,state,now)];
 for(const [i,m] of proposal.matches.entries()){
  const slot=crypto.randomUUID(),round=crypto.randomUUID();
  rows.push(stmt('INSERT INTO schedule_slot(id,season_id,resource_id,proposal_id,starts_at,ends_at,state) VALUES(?,?,?,?,?,?,?)',slot,seasonId,m.slot.resourceId,id,m.slot.startsAt,m.slot.endsAt,'DRAFT'),stmt('INSERT INTO round(id,season_id,category_id,schedule_slot_id,kind,ordinal,state) VALUES(?,?,?,?,?,?,?)',round,seasonId,m.categoryId,slot,m.kind,i+1,'DRAFT'),
   stmt('INSERT INTO round_slot(id,season_id,category_id,round_id,slot,team_id,count_in_ranking) VALUES(?,?,?,?,?,?,?)',crypto.randomUUID(),seasonId,m.categoryId,round,'A',m.teamA,+m.countA),
   stmt('INSERT INTO round_slot(id,season_id,category_id,round_id,slot,team_id,count_in_ranking) VALUES(?,?,?,?,?,?,?)',crypto.randomUUID(),seasonId,m.categoryId,round,'B',m.teamB,+m.countB),...(m.wave?[stmt('INSERT INTO competition_round_group VALUES(?,?)',round,m.wave)]:[]));
 }
 // Maintenance transaction; large live D1 provisioning will require checkpointed proposal staging.
 await db.batch(rows);
 return {id,state,digest};
}
