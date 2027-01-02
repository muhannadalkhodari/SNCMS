import {stmt,type Database,type Statement} from '../db/port.ts';
import {activeSeason} from '../season/active.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {sha256} from '../auth/crypto.ts';
import {localToUtc} from '../operations/deadlines.ts';
import {proposeSchedule,validateSchedule,type TimeSlot,type ScheduledPair,type Busy} from '../robotics/scheduling.ts';
type A='LOCAL'|'CLOUD';
type Window={field:string;start:string;end:string};
type Plan={id:string;status:string;rule_version_id:string;revision:number;roster_digest:string;rest_ms:number;unresolved_count:number;unpaired_count:number;windows_json:string};
async function scope(db:Database,p:Principal,authority?:A){
 const season=await activeSeason(db);if(authority&&(!season.epoch_id||season.authority!==authority))throw Error('NOT_FOUND');
 const canDraft=await permits(db,p,'schedule.write',{seasonId:season.id}),canApprove=await permits(db,p,'season.configure',{seasonId:season.id});
 if(!canDraft&&!canApprove)throw Error('NOT_FOUND');
 const rule=(await db.query<{id:string}>(stmt("SELECT rv.id FROM rule_version rv JOIN season_current_rule s ON s.rule_version_id=rv.id WHERE rv.season_id=? AND rv.approval_status='APPROVED'",season.id)))[0];
 if(!rule||!season.epoch_id)throw Error('RULE_VERSION_REQUIRED');
 return {season,rule,canDraft,canApprove};
}
async function roster(db:Database,seasonId:string){
 const rows=await db.query<{id:string;categoryId:string;revision:number}>(stmt("SELECT id,category_id categoryId,revision FROM team WHERE season_id=? AND registration_status='ACCEPTED' AND roster_status='LOCKED' ORDER BY category_id,id",seasonId));
 return {rows,digest:await sha256(JSON.stringify(rows))};
}
async function fields(db:Database,seasonId:string){return db.query<{id:string;label:string}>(stmt("SELECT id,label FROM venue_resource WHERE season_id=? AND type='FIELD' AND active=1 ORDER BY label,id",seasonId))}
async function externalBusy(db:Database,seasonId:string):Promise<Busy[]>{
 // Reservations without a robot match are retained; a replaceable approved robotic schedule is not treated as external.
 const rows=await db.query<{resource_id:string;starts_at:string;ends_at:string}>(stmt("SELECT s.resource_id,s.starts_at,s.ends_at FROM schedule_slot s WHERE s.season_id=? AND s.state='ACTIVE' AND NOT EXISTS(SELECT 1 FROM round r WHERE r.schedule_slot_id=s.id)",seasonId));
 return rows.map(v=>({resourceId:v.resource_id,startsAt:v.starts_at,endsAt:v.ends_at}));
}
async function auditCount(db:Database,seasonId:string){return (await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',seasonId)))[0]!.n}
function writeGuard(p:Principal,seasonId:string,epochId:string,ruleId:string,authority:A,role:'SCHEDULER'|'SEASON_ADMIN',at:string,count:number,extra='1=1',args:readonly (string|number|null)[]=[]){
 const id=crypto.randomUUID();
 return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM authority_epoch e JOIN season_current_rule cr ON cr.season_id=e.season_id JOIN role_assignment r ON r.season_id=e.season_id JOIN session ss ON ss.user_id=r.user_id AND ss.id=? JOIN user_account u ON u.id=r.user_id WHERE e.id=? AND e.season_id=? AND e.authority=? AND e.state='ACTIVE' AND cr.rule_version_id=? AND r.user_id=? AND r.role_code=? AND r.category_id IS NULL AND r.task_id IS NULL AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE') AND (SELECT COUNT(*) FROM audit_event WHERE season_id=?)=? AND (${extra}) THEN 1 ELSE 0 END`,id,p.sessionId,epochId,seasonId,authority,ruleId,p.userId,role,at,at,seasonId,count,...args),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
async function plan(db:Database,seasonId:string,id:string){return (await db.query<Plan>(stmt('SELECT p.id,p.status,p.rule_version_id,d.revision,d.roster_digest,d.rest_ms,d.unresolved_count,d.unpaired_count,d.windows_json FROM schedule_proposal p JOIN product_schedule_draft d ON d.proposal_id=p.id WHERE p.season_id=? AND p.id=?',seasonId,id)))[0]}
async function planMatches(db:Database,planId:string){
 return db.query<{id:string;slot_id:string;categoryId:string;kind:'NORMAL'|'SUPPORT';teamA:string;teamB:string;countA:number;countB:number;wave:number|null;resourceId:string;startsAt:string;endsAt:string;nameA:string;nameB:string;arena:string;category:string}>(stmt(`SELECT r.id,s.id slot_id,r.category_id categoryId,r.kind,a.team_id teamA,b.team_id teamB,a.count_in_ranking countA,b.count_in_ranking countB,g.wave,s.resource_id resourceId,s.starts_at startsAt,s.ends_at endsAt,coalesce(ta.final_name,ta.initial_name) nameA,coalesce(tb.final_name,tb.initial_name) nameB,v.label arena,c.code category FROM schedule_slot s JOIN round r ON r.schedule_slot_id=s.id JOIN round_slot a ON a.round_id=r.id AND a.slot='A' JOIN round_slot b ON b.round_id=r.id AND b.slot='B' JOIN team ta ON ta.id=a.team_id JOIN team tb ON tb.id=b.team_id JOIN venue_resource v ON v.id=s.resource_id JOIN category c ON c.id=r.category_id LEFT JOIN competition_round_group g ON g.round_id=r.id WHERE s.proposal_id=? ORDER BY s.starts_at,v.label,r.ordinal`,planId));
}
const match=(r:Awaited<ReturnType<typeof planMatches>>[number]):ScheduledPair=>({categoryId:r.categoryId,kind:r.kind,teamA:r.teamA,teamB:r.teamB,countA:!!r.countA,countB:!!r.countB,...(r.wave?{wave:r.wave}:{}),slot:{id:r.slot_id,resourceId:r.resourceId,startsAt:r.startsAt,endsAt:r.endsAt}});
export async function scheduleDesk(db:Database,p:Principal){
 const {season,canDraft,canApprove}=await scope(db,p),list=await db.query<Plan>(stmt('SELECT p.id,p.status,p.rule_version_id,d.revision,d.roster_digest,d.rest_ms,d.unresolved_count,d.unpaired_count,d.windows_json FROM schedule_proposal p JOIN product_schedule_draft d ON d.proposal_id=p.id WHERE p.season_id=? ORDER BY p.created_at DESC LIMIT 20',season.id));
 const dates=(await db.query<{event_day1:string|null;event_day2:string|null}>(stmt('SELECT event_day1,event_day2 FROM season WHERE id=?',season.id)))[0];
 return {canDraft,canApprove,days:[dates?.event_day1,dates?.event_day2].filter(Boolean),fields:await fields(db,season.id),teams:(await roster(db,season.id)).rows.length,timezone:season.timezone,plans:list.map(x=>({id:x.id,state:x.status,revision:x.revision,unresolved:x.unresolved_count,unpaired:x.unpaired_count}))};
}
export async function scheduleDetail(db:Database,p:Principal,id:string){
 const {season,canDraft,canApprove}=await scope(db,p),d=await plan(db,season.id,id);if(!d)throw Error('NOT_FOUND');
 return {canDraft,canApprove,state:d.status,revision:d.revision,unresolved:d.unresolved_count,unpaired:d.unpaired_count,rest:d.rest_ms/60000,fields:await fields(db,season.id),rows:(await planMatches(db,id)).map(r=>({id:r.id,category:r.category,wave:r.wave,teamA:r.nameA,teamB:r.nameB,arena:r.arena,field:r.resourceId,start:r.startsAt,end:r.endsAt}))};
}
function windowsToSlots(w:Window[],tz:string,fieldIds:string[],slotMinutes:number){
 if(!Array.isArray(w)||w.length<1||w.length>30||!Number.isSafeInteger(slotMinutes)||slotMinutes<3||slotMinutes>60)throw Error('INVALID_WINDOWS');
 const normalized=w.map(x=>{if(!x||typeof x.start!=='string'||typeof x.end!=='string'||!fieldIds.includes(x.field))throw Error('INVALID_WINDOWS');const u=(s:string)=>localToUtc(s.length===16?s+':00':s,tz);return {field:x.field,start:u(x.start),end:u(x.end)}});
 for(let i=0;i<normalized.length;i++)for(let j=0;j<i;j++){const a=normalized[i]!,b=normalized[j]!;if(a.field===b.field&&a.start<b.end&&b.start<a.end)throw Error('OVERLAPPING_WINDOWS')}
 const slots:TimeSlot[]=[];for(const [i,x] of normalized.entries()){const start=Date.parse(x.start),end=Date.parse(x.end);if(end<=start||end-start>24*3600000)throw Error('INVALID_WINDOWS');for(let n=start;n+slotMinutes*60000<=end;n+=slotMinutes*60000){if(slots.length>=1000)throw Error('WINDOW_LIMIT');slots.push({id:i+'-'+n,resourceId:x.field,startsAt:new Date(n).toISOString(),endsAt:new Date(n+slotMinutes*60000).toISOString()})}}
 if(!slots.length||new Set(slots.map(x=>x.resourceId+'|'+x.startsAt)).size!==slots.length)throw Error('OVERLAPPING_WINDOWS');return {slots,normalized};
}
export async function createScheduleDraft(db:Database,p:Principal,input:{windows:Window[];slotMinutes:number;restMinutes:number},authority:A,now=new Date()){
 const {season,rule,canDraft}=await scope(db,p,authority);if(!canDraft||!Number.isSafeInteger(input.restMinutes)||input.restMinutes<0||input.restMinutes>120)throw Error('NOT_FOUND');
 const count=await auditCount(db,season.id),r=await roster(db,season.id);if(r.rows.length<2)throw Error('TEAMS_REQUIRED');
 const dates=(await db.query<{event_day1:string|null;event_day2:string|null}>(stmt('SELECT event_day1,event_day2 FROM season WHERE id=?',season.id)))[0];
 const days=[dates?.event_day1,dates?.event_day2].filter(Boolean);
 if(!Array.isArray(input.windows)||!days.length||input.windows.some(w=>!w||typeof w.start!=='string'||typeof w.end!=='string'||!days.includes(w.start.slice(0,10))||!days.includes(w.end.slice(0,10))))throw Error('EVENT_DAYS_REQUIRED');
 const f=await fields(db,season.id),{slots,normalized}=windowsToSlots(input.windows,season.timezone,f.map(x=>x.id),input.slotMinutes);
 const busy=await externalBusy(db,season.id),rest=input.restMinutes*60000,proposal=await proposeSchedule(r.rows,slots,busy,crypto.randomUUID(),rest);
 if(validateSchedule(proposal.matches,busy,rest).length)throw Error('SCHEDULE_CONFLICT');
 const id=crypto.randomUUID(),at=now.toISOString(),state=proposal.unresolved.length||proposal.unpairedTeams.length?'REVIEW_REQUIRED':'DRAFT',digest=await sha256(JSON.stringify({proposal,normalized,rest,r:r.digest})),g=writeGuard(p,season.id,season.epoch_id!,rule.id,authority,'SCHEDULER',at,count);
 const commands:Statement[]=[g.begin,stmt('INSERT INTO schedule_proposal VALUES(?,?,?,?,?,?,?)',id,season.id,rule.id,proposal.seed,digest,state,at),stmt('INSERT INTO product_schedule_draft VALUES(?,?,?,?,?,?,?,?,?,?)',id,season.id,1,r.digest,rest,proposal.unresolved.length,proposal.unpairedTeams.length,JSON.stringify(normalized),p.userId,at)];
 for(const [i,m] of proposal.matches.entries()){
  const slot=crypto.randomUUID(),round=crypto.randomUUID();commands.push(stmt('INSERT INTO schedule_slot VALUES(?,?,?,?,?,?,?)',slot,season.id,m.slot.resourceId,id,m.slot.startsAt,m.slot.endsAt,'DRAFT'),stmt('INSERT INTO round VALUES(?,?,?,?,?,?,?)',round,season.id,m.categoryId,slot,m.kind,i+1,'DRAFT'),stmt('INSERT INTO round_slot VALUES(?,?,?,?,?,?,?)',crypto.randomUUID(),season.id,m.categoryId,round,'A',m.teamA,+m.countA),stmt('INSERT INTO round_slot VALUES(?,?,?,?,?,?,?)',crypto.randomUUID(),season.id,m.categoryId,round,'B',m.teamB,+m.countB),...(m.wave?[stmt('INSERT INTO competition_round_group VALUES(?,?)',round,m.wave)]:[]));
 }
 commands.push(await auditInsert({seasonId:season.id,epochId:season.epoch_id!,actorId:p.userId,action:'SCHEDULE_DRAFT_CREATED',targetKind:'SCHEDULE',targetId:id,priorRevision:0,newRevision:1,reasonCode:state,at}),g.end);
 await db.batch(commands);return {id,state,revision:1,matches:proposal.matches.length,unresolved:proposal.unresolved.length,unpaired:proposal.unpairedTeams.length};
}
export async function editScheduleDraft(db:Database,p:Principal,id:string,b:{revision:number;roundId:string;field:string;start:string},authority:A,now=new Date()){
 const {season,rule,canDraft}=await scope(db,p,authority);if(!canDraft)throw Error('NOT_FOUND');
 const count=await auditCount(db,season.id),d=await plan(db,season.id,id);if(!d||d.status!=='DRAFT'||d.rule_version_id!==rule.id||d.revision!==b.revision)throw Error('STALE_DRAFT');
 const rows=await planMatches(db,id),target=rows.find(x=>x.id===b.roundId),f=await fields(db,season.id);if(!target||!f.some(x=>x.id===b.field))throw Error('NOT_FOUND');
 const start=localToUtc(b.start.length===16?b.start+':00':b.start,season.timezone),end=new Date(Date.parse(start)+Date.parse(target.endsAt)-Date.parse(target.startsAt)).toISOString();
 const windows=JSON.parse(d.windows_json) as Window[];if(!windows.some(w=>w.field===b.field&&w.start<=start&&w.end>=end))throw Error('OUTSIDE_WINDOW');
 const updated=rows.map(r=>match(r.id===b.roundId?{...r,resourceId:b.field,startsAt:start,endsAt:end}:r));
 if(validateSchedule(updated,await externalBusy(db,season.id),d.rest_ms).length)throw Error('SCHEDULE_CONFLICT');
 const revision=d.revision+1,at=now.toISOString(),g=writeGuard(p,season.id,season.epoch_id!,rule.id,authority,'SCHEDULER',at,count,"EXISTS(SELECT 1 FROM product_schedule_draft d JOIN schedule_proposal p ON p.id=d.proposal_id WHERE p.id=? AND p.status='DRAFT' AND d.revision=?)",[id,d.revision]);
 await db.batch([g.begin,stmt("UPDATE schedule_slot SET resource_id=?,starts_at=?,ends_at=? WHERE id=? AND state='DRAFT'",b.field,start,end,target.slot_id),stmt('UPDATE product_schedule_draft SET revision=? WHERE proposal_id=?',revision,id),stmt('INSERT INTO product_schedule_edit VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',crypto.randomUUID(),id,target.id,revision,target.resourceId,target.startsAt,target.endsAt,b.field,start,end,p.userId,at),await auditInsert({seasonId:season.id,epochId:season.epoch_id!,actorId:p.userId,action:'SCHEDULE_DRAFT_EDITED',targetKind:'ROUND',targetId:target.id,priorRevision:d.revision,newRevision:revision,reasonCode:'TIME_FIELD_CHANGE',at}),g.end]);return {revision};
}
export async function approveScheduleDraft(db:Database,p:Principal,id:string,revision:number,authority:A,now=new Date()){
 const {season,rule,canApprove}=await scope(db,p,authority);if(!canApprove)throw Error('NOT_FOUND');
 const count=await auditCount(db,season.id),d=await plan(db,season.id,id),r=await roster(db,season.id);if(!d||d.status!=='DRAFT'||d.revision!==revision||d.rule_version_id!==rule.id||d.roster_digest!==r.digest||d.unpaired_count||d.unresolved_count)throw Error('REVIEW_REQUIRED');
 const rows=await planMatches(db,id),matches=rows.map(match);if(validateSchedule(matches,await externalBusy(db,season.id),d.rest_ms).length)throw Error('SCHEDULE_CONFLICT');
 const rounds=new Map<string,number>();for(const m of matches)for(const t of [m.teamA,m.teamB])rounds.set(t,(rounds.get(t)??0)+1);if(r.rows.some(t=>rounds.get(t.id)!==4)||rounds.size!==r.rows.length)throw Error('INCOMPLETE_PLAN');
 // Replace only untouched planned schedule. Any prior preparation, draw, attempt or nonplanned round blocks replacement.
 const conflict="SELECT 1 FROM round r JOIN schedule_slot s ON s.id=r.schedule_slot_id JOIN schedule_proposal p ON p.id=s.proposal_id WHERE r.season_id=? AND p.status='APPROVED' AND (r.state NOT IN('PLANNED','DRAFT') OR r.kind<>'NORMAL' OR EXISTS(SELECT 1 FROM schedule_slot other WHERE other.proposal_id=p.id AND other.state='ACTIVE' AND NOT EXISTS(SELECT 1 FROM round rr WHERE rr.schedule_slot_id=other.id)) OR EXISTS(SELECT 1 FROM round_attempt a WHERE a.round_id=r.id) OR EXISTS(SELECT 1 FROM draw x WHERE x.round_id=r.id) OR EXISTS(SELECT 1 FROM round_task_link l WHERE l.round_id=r.id))";
 if((await db.query(stmt(conflict,season.id))).length)throw Error('ACTIVE_OPERATIONS_BLOCK_REPLACEMENT');
 const at=now.toISOString(),g=writeGuard(p,season.id,season.epoch_id!,rule.id,authority,'SEASON_ADMIN',at,count,"EXISTS(SELECT 1 FROM product_schedule_draft d JOIN schedule_proposal p ON p.id=d.proposal_id WHERE p.id=? AND p.status='DRAFT' AND d.revision=?) AND NOT EXISTS("+conflict+")",[id,revision,season.id]);
 await db.batch([g.begin,stmt("UPDATE round SET state='VOID' WHERE schedule_slot_id IN(SELECT s.id FROM schedule_slot s JOIN schedule_proposal p ON p.id=s.proposal_id WHERE s.season_id=? AND p.status='APPROVED')",season.id),stmt("UPDATE schedule_slot SET state='CANCELED' WHERE season_id=? AND proposal_id IN(SELECT id FROM schedule_proposal WHERE season_id=? AND status='APPROVED') AND id IN(SELECT schedule_slot_id FROM round)",season.id,season.id),stmt("UPDATE schedule_proposal SET status='SUPERSEDED' WHERE season_id=? AND status='APPROVED' AND id IN(SELECT DISTINCT s.proposal_id FROM schedule_slot s JOIN round r ON r.schedule_slot_id=s.id)",season.id),stmt("UPDATE schedule_proposal SET status='APPROVED' WHERE id=? AND status='DRAFT'",id),stmt("UPDATE schedule_slot SET state='ACTIVE' WHERE proposal_id=? AND state='DRAFT'",id),stmt("UPDATE round SET state='PLANNED' WHERE schedule_slot_id IN(SELECT id FROM schedule_slot WHERE proposal_id=?) AND state='DRAFT'",id),await auditInsert({seasonId:season.id,epochId:season.epoch_id!,actorId:p.userId,action:'SCHEDULE_APPROVED',targetKind:'SCHEDULE',targetId:id,priorRevision:revision,newRevision:revision,reasonCode:'MANAGER_APPROVAL',at}),g.end]);return {id,state:'APPROVED'};
}
