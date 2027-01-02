import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';
import {auditInsert} from '../access/audit.ts';
import {collectResults} from '../results/snapshot.ts';
import {applyCommitteeOrders,committeeAllocationChoice,type Kind} from '../results/committee.ts';
type A='LOCAL'|'CLOUD';
async function scope(db:Database,code:string,authority:A){
 const season=await activeSeason(db);if(!['SCHOOL','UNI'].includes(code)||season.authority!==authority||!season.epoch_id)throw Error('NOT_FOUND');
 const cat=(await db.query<{category_id:string;rule_version_id:string}>(stmt('SELECT c.id category_id,r.rule_version_id FROM category c JOIN season_current_rule r ON r.season_id=c.season_id WHERE c.season_id=? AND c.code=?',season.id,code)))[0];if(!cat)throw Error('NOT_FOUND');
 return {seasonId:season.id,categoryId:cat.category_id,ruleVersionId:cat.rule_version_id,epochId:season.epoch_id};
}
type S=Awaited<ReturnType<typeof scope>>;
type Current=Awaited<ReturnType<typeof collectResults>>;
type Proposal={id:string;kind:Kind;basis:string;payload_json:string;decision_ref:string;proposer_id:string;proposer:string;created_at:string};
function basis(c:Current,kind:Kind){return kind==='TIES'?c.committee.tieBasis:c.committee.allocationBasis}
function canPropose(c:Current,kind:Kind){return kind==='TIES'?c.committee.canProposeTies:c.committee.canProposeAllocation}
function validate(c:Current,kind:Kind,payload:unknown,id:string){if(!canPropose(c,kind))throw Error('COMMITTEE_NOT_READY');
 if(kind==='TIES')applyCommitteeOrders(c.committee.baseRankings,c.committee.groups,payload);
 else committeeAllocationChoice(c.committee.category,c.committee.rankings,c.committee.candidates,payload,id);
}
const proposals=(db:Database,s:S)=>db.query<Proposal>(stmt(`SELECT p.id,p.kind,p.basis,p.payload_json,p.decision_ref,p.proposer_id,coalesce(sp.display_name,u.login) proposer,p.created_at FROM product_committee_proposal p JOIN user_account u ON u.id=p.proposer_id LEFT JOIN staff_profile sp ON sp.user_id=u.id AND sp.season_id=p.season_id WHERE p.season_id=? AND p.category_id=? AND p.rule_version_id=? AND NOT EXISTS(SELECT 1 FROM product_committee_approval a WHERE a.proposal_id=p.id) ORDER BY p.created_at DESC LIMIT 100`,s.seasonId,s.categoryId,s.ruleVersionId));
export async function committeeDesk(db:Database,p:Principal,code:string,authority:A){
 const s=await scope(db,code,authority),compute=await permits(db,p,'result.compute',s),approve=await permits(db,p,'result.approve',s);if(!compute&&!approve)throw Error('NOT_FOUND');
 const c=await collectResults(db,s,authority),rows=await proposals(db,s),teams=await db.query<{id:string;code:string;name:string}>(stmt('SELECT id,team_code code,coalesce(final_name,initial_name) name FROM team WHERE season_id=? AND category_id=? ORDER BY team_code',s.seasonId,s.categoryId)),x=c.committee;
 const used=new Set(x.baseAllocation.seats.map(s=>s.teamId));return {compute,approve,teams,groups:x.groups,tiesReady:x.canProposeTies,allocationReady:x.canProposeAllocation,tieBasis:x.tieBasis,allocationBasis:x.allocationBasis,allocationReview:x.baseAllocation.review,eligibleExtras:x.candidates.filter(id=>!used.has(id)),tiesApproved:x.tieDecision?{reference:x.tieDecision.reference,payload:x.tieDecision.payload}:null,allocationApproved:x.allocationDecision?{reference:x.allocationDecision.reference,payload:x.allocationDecision.payload}:null,
 pending:rows.filter(r=>r.basis===basis(c,r.kind)&&canPropose(c,r.kind)).map(r=>({id:r.id,kind:r.kind,reference:r.decision_ref,payload:JSON.parse(r.payload_json),proposer:r.proposer,canApprove:approve&&r.proposer_id!==p.userId}))};
}
function guard(p:Principal,s:S,authority:A,role:'RESULTS'|'SEASON_ADMIN',at:string,count:number){
 const id=crypto.randomUUID();return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM season v JOIN authority_epoch e ON e.season_id=v.id JOIN season_current_rule cr ON cr.season_id=v.id JOIN role_assignment ra ON ra.season_id=v.id JOIN session ss ON ss.id=? AND ss.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id WHERE v.id=? AND v.status='ACTIVE' AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND cr.rule_version_id=? AND ra.user_id=? AND ra.role_code=? AND (ra.category_id IS NULL OR ra.category_id=?) AND ra.task_id IS NULL AND ra.state='ACTIVE' AND (ra.valid_until IS NULL OR ra.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE') AND (SELECT COUNT(*) FROM audit_event WHERE season_id=?)=? THEN 1 ELSE 0 END`,id,p.sessionId,s.seasonId,s.epochId,authority,s.ruleVersionId,p.userId,role,s.categoryId,at,at,s.seasonId,count),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
export async function committeeAction(db:Database,p:Principal,code:string,authority:A,action:string,b:Record<string,unknown>,now=new Date()){
 const s=await scope(db,code,authority),isApproval=action==='approve';if(!isApproval&&action!=='propose'||!await permits(db,p,isApproval?'result.approve':'result.compute',s,now))throw Error('NOT_FOUND');
 const c=await collectResults(db,s,authority,now),at=now.toISOString(),g=guard(p,s,authority,isApproval?'SEASON_ADMIN':'RESULTS',at,c.auditCount);
 let id:string,kind:Kind,ops=[];
 if(action==='propose'){
  if(!['TIES','ALLOCATION'].includes(String(b.kind))||typeof b.reference!=='string'||b.reference.trim().length<4||b.reference.length>200||/[\u0000-\u001f\u007f]/.test(b.reference))throw Error('DECISION_REFERENCE_REQUIRED');
  kind=b.kind as Kind;id=crypto.randomUUID();if(b.basis!==basis(c,kind))throw Error('STALE_COMMITTEE_INPUT');validate(c,kind,b.payload,id);
  ops.push(stmt('INSERT INTO product_committee_proposal VALUES(?,?,?,?,?,?,?,?,?,?)',id,s.seasonId,s.categoryId,s.ruleVersionId,kind,b.basis as string,JSON.stringify(b.payload),b.reference.trim(),p.userId,at));
 }else{
  if(typeof b.id!=='string')throw Error('INVALID_DECISION');id=b.id;
  const proposal=(await proposals(db,s)).find(r=>r.id===id);if(!proposal||proposal.proposer_id===p.userId)throw Error('INDEPENDENT_REVIEW_REQUIRED');
  kind=proposal.kind;if(proposal.basis!==basis(c,kind))throw Error('STALE_COMMITTEE_INPUT');validate(c,kind,JSON.parse(proposal.payload_json),id);
  ops.push(stmt('INSERT INTO product_committee_approval VALUES(?,?,?,?,?,?,?,?)',id,s.seasonId,s.categoryId,s.ruleVersionId,kind,proposal.basis,p.userId,at));
 }
 await db.batch([g.begin,...ops,await auditInsert({seasonId:s.seasonId,epochId:s.epochId,actorId:p.userId,action:isApproval?'COMMITTEE_DECISION_APPROVED':'COMMITTEE_DECISION_PROPOSED',targetKind:'CATEGORY',targetId:s.categoryId,priorRevision:null,newRevision:null,reasonCode:kind,at}),g.end]);
 return {id,state:isApproval?'APPROVED':'PROPOSED'};
}
