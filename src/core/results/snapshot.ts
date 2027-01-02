import {resolveTieBreaks} from '../robotics/tie-breaks.ts';
import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {sha256} from '../auth/crypto.ts';
import {auditInsert} from '../access/audit.ts';
import {phaseMilestone,type PhaseScope} from '../evaluation/phases.ts';
import {readSocialTeam,type LateDaysPolicy} from '../evaluation/social-result.ts';
import {conductEligibility} from '../evaluation/conduct.ts';
import {readEffectiveRoundScore} from '../robotics/approval.ts';
import type {CountedResult} from '../robotics/ranking.ts';
import type {RobotCategory} from '../robotics/animals.ts';
import {overallMetrics,type OverallInput} from './overall.ts';
import {buildRankings,allocateCategory,type CommitteeAllocation} from './awards.ts';
import {committeeGroups,applyCommitteeOrders,approvedCommittee,committeeAllocationChoice} from './committee.ts';
import {display,fromExact,type Exact} from '../evaluation/exact.ts';
type Authority='LOCAL'|'CLOUD';
type Scope=PhaseScope;
const safe=(v:string)=>/^[A-Za-z0-9_-]{3,100}$/.test(v);
const reason=(v:string)=>/^[A-Z][A-Z0-9_]{2,63}$/.test(v);
type Config={lateDaysPolicy?:LateDaysPolicy;committeeAllocation?:CommitteeAllocation};
type Team={id:string;team_code:string;team_name:string;revision:number;roster_status:string};
type Mark={id:string;component:string;score_n:string;score_d:string;submission_rev_id:string|null;revision:number};
async function scope(db:Database,s:Scope,authority:Authority){
 const c=(await db.query<{code:RobotCategory;config_json:string;source_digest:string}>(stmt("SELECT c.code,r.config_json,r.source_digest FROM category c JOIN season_current_rule cr ON cr.season_id=c.season_id JOIN rule_version r ON r.id=cr.rule_version_id AND r.approval_status='APPROVED' JOIN authority_epoch e ON e.season_id=c.season_id AND e.state='ACTIVE' WHERE c.id=? AND c.season_id=? AND r.id=? AND e.id=? AND e.authority=?",s.categoryId,s.seasonId,s.ruleVersionId,s.epochId,authority)))[0];if(!c||!['SCHOOL','UNI'].includes(c.code))throw Error('RESULT_SCOPE');return c;
}
const auditCount=async(db:Database,s:Scope)=>(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',s.seasonId)))[0]!.n;
async function timely(db:Database,s:Scope,teamId:string,kind:string,revisionId?:string|null){
 const row=(await db.query<{id:string;verification_id:string}>(stmt(`SELECT r.id,v.id verification_id FROM submission sub JOIN submission_rev r ON r.submission_id=sub.id JOIN submission_verification v ON v.submission_rev_id=r.id AND v.revision=(SELECT MAX(x.revision) FROM submission_verification x WHERE x.submission_rev_id=r.id) WHERE sub.team_id=? AND sub.season_id=? AND sub.kind=? AND r.rule_version_id=? AND v.accessibility='VALID' AND v.deadline_status='ON_TIME' AND r.time_provenance<>'UNVERIFIED' ORDER BY r.source_at DESC,r.number DESC LIMIT 1`,teamId,s.seasonId,kind,s.ruleVersionId)))[0]??null;
 return revisionId&&row?.id!==revisionId?null:row;
}
export async function collectResults(db:Database,s:Scope,authority:Authority,now=new Date()){
 const before=await auditCount(db,s),c=await scope(db,s,authority),config=JSON.parse(c.config_json) as Config;
 const end=await phaseMilestone(db,s,'DAY2_END'),closed=end!==null&&Date.parse(end)<=now.getTime();
 const teams=await db.query<Team>(stmt("SELECT id,team_code,COALESCE(final_name,initial_name) team_name,revision,roster_status FROM team WHERE season_id=? AND category_id=? AND registration_status='ACCEPTED' ORDER BY team_code,id",s.seasonId,s.categoryId));
 const inputs:OverallInput[]=[],manifest:unknown[]=[],reviews:string[]=[];
 if(!closed)reviews.push('EVENT_NOT_CLOSED');
 if(!teams.length)reviews.push('NO_ACCEPTED_TEAMS');
 const pending=await db.query<{id:string}>(stmt('SELECT a.id FROM appeal a WHERE a.season_id=? AND a.category_id=? AND NOT EXISTS(SELECT 1 FROM appeal_decision d WHERE d.appeal_id=a.id) ORDER BY a.id',s.seasonId,s.categoryId));if(pending.length)reviews.push('OPEN_APPEALS');
 const phases=await db.query<{id:string;phase:string;appeal_until:string}>(stmt("SELECT a.id,a.phase,a.appeal_until FROM phase_announcement a WHERE a.season_id=? AND a.category_id=? AND a.rule_version_id=? AND a.revision=(SELECT MAX(x.revision) FROM phase_announcement x WHERE x.season_id=a.season_id AND x.category_id=a.category_id AND x.phase=a.phase) ORDER BY a.phase",s.seasonId,s.categoryId,s.ruleVersionId));
 if(phases.length!==2)reviews.push('PHASE_ANNOUNCEMENT_REQUIRED');
 const roundAnnouncements=await db.query<{id:string;approval_id:string;appeal_until:string}>(stmt("SELECT n.id,n.approval_id,n.appeal_until FROM round_announcement n JOIN round_attempt a ON a.id=n.attempt_id WHERE a.season_id=? AND a.category_id=? AND a.rule_version_id=? ORDER BY n.id",s.seasonId,s.categoryId,s.ruleVersionId));
 if([...phases,...roundAnnouncements].some(n=>Date.parse(n.appeal_until)>=now.getTime()))reviews.push('APPEAL_WINDOW_OPEN');
 for(const t of teams){
  const engineering=await timely(db,s,t.id,'ENGINEERING'),slots=await db.query<{slot:string;round_id:string;state:string;attempt_id:string|null;approval_id:string|null;attempt_rule:string|null}>(stmt(`SELECT rs.slot,rs.round_id,r.state,a.id attempt_id,a.rule_version_id attempt_rule,(SELECT p.id FROM round_approval p WHERE p.attempt_id=a.id ORDER BY p.revision DESC LIMIT 1) approval_id FROM round_slot rs JOIN round r ON r.id=rs.round_id LEFT JOIN round_attempt a ON a.round_id=r.id AND a.state<>'VOID' AND a.attempt_no=(SELECT MAX(x.attempt_no) FROM round_attempt x WHERE x.round_id=r.id AND x.state<>'VOID') WHERE rs.team_id=? AND rs.season_id=? AND rs.category_id=? AND rs.count_in_ranking=1 AND r.state<>'VOID' ORDER BY r.ordinal,r.id`,t.id,s.seasonId,s.categoryId));
  const results:CountedResult[]=[];for(const sl of slots){const effective=sl.attempt_id&&sl.attempt_rule===s.ruleVersionId?await readEffectiveRoundScore(db,sl.attempt_id):null,score=effective?.find(r=>r.slot===sl.slot&&r.count_in_ranking===1);
   if(score&&typeof score.score==='number'&&typeof score.violation_count==='number'){results.push({state:'PLAYED',score:score.score,violations:score.violation_count});if(!roundAnnouncements.some(n=>n.approval_id===sl.approval_id))reviews.push('ROUND_ANNOUNCEMENT_REQUIRED:'+t.team_code);}else{results.push({state:'MISSED'});if(sl.attempt_id||sl.state==='RUNNING'||sl.state==='ENDED')reviews.push('ROUND_REVIEW:'+t.team_code);}
  }
  if(results.length>4)throw Error('COUNTED_ROUNDS_INVALID');
  const marks=await db.query<Mark>(stmt(`SELECT id,component,score_n,score_d,submission_rev_id,revision FROM evaluation_approval e WHERE team_id=? AND season_id=? AND category_id=? AND department='RESEARCH' AND rule_version_id=? AND NOT EXISTS(SELECT 1 FROM evaluation_correction_request c WHERE c.prior_approval_id=e.id AND c.closed_at IS NULL) AND revision=(SELECT MAX(x.revision) FROM evaluation_approval x WHERE x.team_id=e.team_id AND x.department=e.department AND x.component=e.component AND x.rule_version_id=e.rule_version_id) ORDER BY component`,t.id,s.seasonId,s.categoryId,s.ruleVersionId));
  const get=(component:string)=>marks.find(m=>m.component===component),value=(m:Mark|undefined):Exact|null=>m?{numerator:m.score_n,denominator:m.score_d}:null;
  const report=get('REPORT'),presentation=get('PRESENTATION'),discussion=get('DISCUSSION'),r=report?.submission_rev_id?await timely(db,s,t.id,'RESEARCH_REPORT',report.submission_rev_id):null,p=presentation?.submission_rev_id?await timely(db,s,t.id,'RESEARCH_SLIDES',presentation.submission_rev_id):null;
  const social=await readSocialTeam(db,t.id,s.seasonId,s.ruleVersionId,closed),conduct=await conductEligibility(db,t.id,s.ruleVersionId);
  if(t.roster_status!=='LOCKED')reviews.push('ROSTER_REVIEW:'+t.team_code);
  if(report&&!r||presentation&&!p)reviews.push('RESEARCH_RECEIPT_REVIEW:'+t.team_code);
  const input:OverallInput={teamId:t.id,robotics:{teamId:t.id,engineeringOnTime:!!engineering,results},research:{teamId:t.id,report:value(report),presentation:value(presentation),discussion:value(discussion),reportOnTime:!!r,presentationOnTime:!!p,discussionAttended:!!discussion},social:{teamId:t.id,challenges:social},conduct};
  inputs.push(input);manifest.push({team:t,engineering,slots,marks,r,p,social,conduct,results});
 }
 const tieBreak=await resolveTieBreaks(db,s,c.code,inputs.filter(t=>t.conduct==='ELIGIBLE').map(t=>t.robotics));for(const input of inputs){const order=tieBreak.orders.get(input.teamId);if(order!==undefined)input.robotics={...input.robotics,tieBreakOrder:order}}
 const baseRankings=buildRankings(c.code,inputs,config.lateDaysPolicy??null),groups=committeeGroups(baseRankings);
 const rawSource={scope:s,ruleDigest:c.source_digest,closed,end,pending,phases,roundAnnouncements,tieBreakEvidence:tieBreak.evidence,manifest};
 const tieBasis=await sha256(JSON.stringify(rawSource)),tieDecision=await approvedCommittee(db,s,'TIES',tieBasis);
 const decisionReady=reviews.length===0&&!Object.values(baseRankings).some(rows=>rows.some(r=>r.unresolved&&r.reason!=='COMMITTEE_TIE_REQUIRED'));
 const rankings=tieDecision&&groups.length&&decisionReady?applyCommitteeOrders(baseRankings,groups,tieDecision.payload):baseRankings,candidates=rankings.OVERALL.filter(t=>t.eligible&&t.reason!=='COMMITTEE_DISQUALIFIED').map(t=>t.teamId);
 const allocationBasis=await sha256(JSON.stringify([tieBasis,tieDecision?.id??null,rankings])),allocationDecision=await approvedCommittee(db,s,'ALLOCATION',allocationBasis);
 const readyAllocation=decisionReady&&!Object.values(rankings).some(rows=>rows.some(r=>r.unresolved)),baseAllocation=allocateCategory(c.code,rankings,candidates,config.committeeAllocation??null);
 const allocation=allocationDecision&&readyAllocation?committeeAllocationChoice(c.code,rankings,candidates,allocationDecision.payload,allocationDecision.id).result:baseAllocation;
 const computed={rankings,allocation};reviews.push(...allocation.review);
 const names=new Map(teams.map(t=>[t.id,{teamCode:t.team_code,teamName:t.team_name}]));
 const fmt=(v:Exact|null)=>v?display(fromExact(v)):null;
 const projection={category:c.code,teams:inputs.map(input=>{const m=overallMetrics(c.code,input,config.lateDaysPolicy??null);const ranks=Object.fromEntries(Object.entries(computed.rankings).map(([track,rows])=>[track,rows.find(t=>t.teamId===input.teamId)?.rank??null]));return {...names.get(input.teamId)!,robotics:fmt(m.robotics),research:fmt(m.research),social:fmt(m.social),overall:m.display,complete:m.complete,ranks};}),awards:computed.allocation.awards.map(a=>({track:a.track,place:a.place,...names.get(a.teamId)!})),camp:computed.allocation.seats.map(a=>({basis:a.basis,...names.get(a.teamId)!}))};
 const source={...rawSource,committee:{ties:tieDecision?.id??null,allocation:allocationDecision?.id??null},allocation:computed.allocation,rankings:computed.rankings},digest=await sha256(JSON.stringify(source)),after=await auditCount(db,s);
 if(before!==after)throw Error('RESULT_INPUT_CHANGED');
 return {digest,projection,manifest:source,review:[...new Set(reviews)].sort(),auditCount:after,committee:{category:c.code,groups,baseRankings,rankings,candidates,tieBasis,allocationBasis,tieDecision,allocationDecision,canProposeTies:decisionReady&&groups.length>0&&!tieDecision,canProposeAllocation:readyAllocation&&!allocationDecision&&!config.committeeAllocation,baseAllocation}};
}
async function guard(db:Database,p:Principal,s:Scope,authority:Authority,role:'RESULTS'|'SEASON_ADMIN',at:string,count:number,revision:number){
 if(!await permits(db,p,role==='RESULTS'?'result.compute':'result.approve',{seasonId:s.seasonId,categoryId:s.categoryId},new Date(at)))throw Error('NOT_FOUND');
 const id=crypto.randomUUID();return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM authority_epoch e JOIN season_current_rule cr ON cr.season_id=e.season_id JOIN role_assignment r ON r.season_id=e.season_id JOIN session ss ON ss.id=? AND ss.user_id=r.user_id JOIN user_account u ON u.id=r.user_id WHERE e.id=? AND e.authority=? AND e.state='ACTIVE' AND cr.rule_version_id=? AND r.user_id=? AND r.role_code=? AND r.state='ACTIVE' AND r.task_id IS NULL AND (r.category_id IS NULL OR r.category_id=?) AND (r.valid_until IS NULL OR r.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE') AND (SELECT COUNT(*) FROM audit_event WHERE season_id=?)=? AND COALESCE((SELECT MAX(revision) FROM result_snapshot WHERE season_id=? AND category_id=?),0)=? THEN 1 ELSE 0 END`,id,p.sessionId,s.epochId,authority,s.ruleVersionId,p.userId,role,s.categoryId,at,at,s.seasonId,count,s.seasonId,s.categoryId,revision),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
type Head={id:string;revision:number;input_digest:string;created_by:string;review_json:string;projection_json:string;season_id:string;category_id:string;rule_version_id:string;epoch_id:string};
async function head(db:Database,s:Scope){return (await db.query<Head>(stmt('SELECT * FROM result_snapshot WHERE season_id=? AND category_id=? ORDER BY revision DESC LIMIT 1',s.seasonId,s.categoryId)))[0]??null}
export async function stageResults(db:Database,p:Principal,s:Scope,authority:Authority,expectedRevision:number,now=new Date()){
 if(!await permits(db,p,'result.compute',{seasonId:s.seasonId,categoryId:s.categoryId},now))throw Error('NOT_FOUND');
 const old=await head(db,s);if((old?.revision??0)!==expectedRevision)throw Error('STALE_SNAPSHOT');
 const c=await collectResults(db,s,authority,now),at=now.toISOString(),g=await guard(db,p,s,authority,'RESULTS',at,c.auditCount,expectedRevision),id=crypto.randomUUID();
 await db.batch([g.begin,stmt('INSERT INTO result_snapshot VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',id,s.seasonId,s.categoryId,s.ruleVersionId,s.epochId,expectedRevision+1,c.digest,JSON.stringify(c.manifest),JSON.stringify(c.projection),JSON.stringify(c.review),old?.id??null,p.userId,at),await auditInsert({seasonId:s.seasonId,epochId:s.epochId,actorId:p.userId,action:'RESULT_SNAPSHOT',targetKind:'CATEGORY',targetId:s.categoryId,priorRevision:expectedRevision,newRevision:expectedRevision+1,reasonCode:'RESULT_COMPUTED',at}),g.end]);return {id,revision:expectedRevision+1,digest:c.digest,review:c.review,projection:c.projection};
}
export async function approveResults(db:Database,p:Principal,s:Scope,authority:Authority,input:{snapshotId:string;digest:string;privacyReviewed:boolean;privacyRef:string;reasonCode:string},now=new Date()){
 if(!await permits(db,p,'result.approve',{seasonId:s.seasonId,categoryId:s.categoryId},now))throw Error('NOT_FOUND');
 if(input.privacyReviewed!==true||!safe(input.privacyRef)||!reason(input.reasonCode))throw Error('PRIVACY_REVIEW_REQUIRED');
 const old=await head(db,s);if(!old||old.id!==input.snapshotId||old.created_by===p.userId||old.input_digest!==input.digest||JSON.parse(old.review_json).length)throw Error('RESULT_REVIEW_REQUIRED');
 const current=await collectResults(db,s,authority,now);if(current.digest!==old.input_digest||current.review.length)throw Error('STALE_RESULT_INPUT');
 const at=now.toISOString(),g=await guard(db,p,s,authority,'SEASON_ADMIN',at,current.auditCount,old.revision),id=crypto.randomUUID();
 await db.batch([g.begin,stmt('INSERT INTO result_approval VALUES(?,?,?,?,?,?)',id,old.id,p.userId,input.privacyRef,input.reasonCode,at),await auditInsert({seasonId:s.seasonId,epochId:s.epochId,actorId:p.userId,action:'RESULT_APPROVED',targetKind:'CATEGORY',targetId:s.categoryId,priorRevision:old.revision,newRevision:old.revision,reasonCode:input.reasonCode,at}),g.end]);return {id,snapshotId:old.id,revision:old.revision};
}
export async function closeResults(db:Database,p:Principal,s:Scope,authority:Authority,approvalId:string,reasonCode:string,now=new Date()){
 if(!reason(reasonCode)||!await permits(db,p,'result.approve',{seasonId:s.seasonId,categoryId:s.categoryId},now))throw Error('NOT_FOUND');
 const old=await head(db,s),approval=(await db.query<{id:string;snapshot_id:string}>(stmt('SELECT id,snapshot_id FROM result_approval WHERE id=?',approvalId)))[0];if(!old||approval?.snapshot_id!==old.id)throw Error('RESULT_APPROVAL_REQUIRED');
 const c=await collectResults(db,s,authority,now);if(c.digest!==old.input_digest||c.review.length)throw Error('STALE_RESULT_INPUT');
 const at=now.toISOString(),g=await guard(db,p,s,authority,'SEASON_ADMIN',at,c.auditCount,old.revision),id=crypto.randomUUID();await db.batch([g.begin,stmt('INSERT INTO result_closure VALUES(?,?,?,?,?)',id,approvalId,p.userId,reasonCode,at),await auditInsert({seasonId:s.seasonId,epochId:s.epochId,actorId:p.userId,action:'RESULT_CLOSED',targetKind:'CATEGORY',targetId:s.categoryId,priorRevision:old.revision,newRevision:old.revision,reasonCode,at}),g.end]);return {id};
}
