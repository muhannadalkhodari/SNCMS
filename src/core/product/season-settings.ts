import {stmt,type Database,type Statement} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';
import {auditInsert} from '../access/audit.ts';
import {sha256} from '../auth/crypto.ts';
import {localToUtc} from '../operations/deadlines.ts';
import {decimal,compare,frac} from '../evaluation/exact.ts';
type A='LOCAL'|'CLOUD';
export const milestoneKinds=['PROFILE','ENGINEERING','RESEARCH_REPORT','RESEARCH_SLIDES','SOCIAL_C1','SOCIAL_C2','DAY1_START','DAY1_END','DAY2_START','DAY2_COUNT_WINDOW_END','DAY2_END'] as const;
type Kind=typeof milestoneKinds[number];
type Row={id:string;version:string;config_json:string;source_digest:string;event_day1:string|null;event_day2:string|null;revision:number};
async function context(db:Database,p:Principal,authority:A){
 const season=await activeSeason(db);if(season.authority!==authority||!season.epoch_id||!await permits(db,p,'season.configure',{seasonId:season.id}))throw Error('NOT_FOUND');
 const rule=(await db.query<Row>(stmt("SELECT r.id,r.version,r.config_json,r.source_digest,s.event_day1,s.event_day2,s.revision FROM season_current_rule c JOIN rule_version r ON r.id=c.rule_version_id AND r.approval_status='APPROVED' JOIN season s ON s.id=c.season_id WHERE c.season_id=?",season.id)))[0];if(!rule)throw Error('NOT_FOUND');
 const count=(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',season.id)))[0]!.n;
 return {season,rule,count};
}
type C=Awaited<ReturnType<typeof context>>;
const boundTables=['roster_review','submission_rev','inspection','schedule_proposal','evaluation_assignment','evaluation_chief_scope','round_attempt','evaluation_approval','phase_announcement','result_snapshot','conduct_event'];
// A cutover cannot strand already rule-bound evidence, tasks, schedules, or marks. Human impact review and explicit migration are required then.
const safeRuleSql=boundTables.map(t=>"NOT EXISTS(SELECT 1 FROM "+t+" WHERE season_id=?)").join(' AND ');
async function canChangeRule(db:Database,c:C){return !!(await db.query<{ok:number}>(stmt('SELECT CASE WHEN '+safeRuleSql+' THEN 1 ELSE 0 END ok',...boundTables.map(()=>c.season.id))))[0]?.ok}
function reference(v:unknown){if(typeof v!=='string'||v.trim().length<4||v.trim().length>180||/[\u0000-\u001f\u007f]/.test(v))throw Error('DECISION_REFERENCE_REQUIRED');return v.trim()}
type Milestone={id:string;kind:Kind;category_id:string|null;at_utc:string|null;decision_ref:string|null};
const milestones=(db:Database,c:C)=>db.query<Milestone>(stmt("SELECT m.id,m.kind,m.category_id,m.at_utc,d.decision_ref FROM milestone m LEFT JOIN product_milestone_decision d ON d.milestone_id=m.id WHERE m.season_id=? AND m.rule_version_id=? ORDER BY m.kind,m.category_id",c.season.id,c.rule.id));
function policyView(config:Record<string,unknown>){return {boundary:config.submissionDeadlineBoundary??null,research:config.researchAggregation??null,social:config.socialAggregation??null,lateDays:config.lateDaysPolicy??null,syntheticExercise:config.syntheticPolicyExercise===true}}
export async function seasonSettings(db:Database,p:Principal,authority:A){
 const c=await context(db,p,authority),config=JSON.parse(c.rule.config_json),canActivate=await canChangeRule(db,c);
 const drafts=await db.query<{id:string;version:string;config_json:string;decision_ref:string;proposer_id:string;name:string;created_at:string}>(stmt(`SELECT r.id,r.version,r.config_json,pp.decision_ref,pp.proposer_id,coalesce(sp.display_name,u.login) name,pp.created_at FROM product_rule_proposal pp JOIN rule_version r ON r.id=pp.rule_id AND r.approval_status='DRAFT' JOIN user_account u ON u.id=pp.proposer_id LEFT JOIN staff_profile sp ON sp.user_id=u.id AND sp.season_id=pp.season_id WHERE pp.season_id=? AND pp.base_rule_id=? ORDER BY pp.created_at DESC LIMIT 20`,c.season.id,c.rule.id));
 const dates=await milestones(db,c);
 return {title:c.season.title,timezone:c.season.timezone,version:c.rule.version,day1:c.rule.event_day1,day2:c.rule.event_day2,revision:c.rule.revision,policy:policyView(config),canActivate,dates:milestoneKinds.map(kind=>({kind,atUtc:dates.find(m=>m.kind===kind&&m.category_id===null)?.at_utc??null,configured:dates.some(m=>m.kind===kind),reference:dates.find(m=>m.kind===kind&&m.category_id===null)?.decision_ref??null})),drafts:drafts.map(d=>({id:d.id,version:d.version,policy:policyView(JSON.parse(d.config_json)),reference:d.decision_ref,proposer:d.name,canApprove:canActivate&&d.proposer_id!==p.userId}))};
}
function guard(c:C,p:Principal,authority:A,at:string){
 const g=crypto.randomUUID();
 return {start:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM season s JOIN season_current_rule cr ON cr.season_id=s.id JOIN authority_epoch e ON e.season_id=s.id JOIN role_assignment ra ON ra.season_id=s.id JOIN session ss ON ss.id=? AND ss.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id WHERE s.id=? AND s.status='ACTIVE' AND cr.rule_version_id=? AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND ra.user_id=? AND ra.role_code='SEASON_ADMIN' AND ra.category_id IS NULL AND ra.task_id IS NULL AND ra.state='ACTIVE' AND (ra.valid_until IS NULL OR ra.valid_until>?) AND ss.revoked_at IS NULL AND ss.expires_at>? AND u.state='ACTIVE') AND (SELECT COUNT(*) FROM audit_event WHERE season_id=?)=? THEN 1 ELSE 0 END`,g,p.sessionId,c.season.id,c.rule.id,c.season.epoch_id,authority,p.userId,at,at,c.season.id,c.count),end:stmt('DELETE FROM write_guard WHERE id=?',g)};
}
function dateOrder(rows:Milestone[],kind:Kind,value:string){
 const dates=new Map(rows.filter(x=>x.category_id===null&&x.at_utc).map(x=>[x.kind,x.at_utc!]));dates.set(kind,value);
 const order:Kind[]=['DAY1_START','DAY1_END','DAY2_START','DAY2_COUNT_WINDOW_END','DAY2_END'];const known=order.map(k=>dates.get(k)).filter((v):v is string=>!!v);
 if(known.some((v,i)=>i>0&&v<=known[i-1]!))throw Error('MILESTONE_ORDER');
 for(const k of ['ENGINEERING','RESEARCH_REPORT','RESEARCH_SLIDES','SOCIAL_C1','SOCIAL_C2'] as const)if(dates.get(k)&&dates.get('DAY1_END')&&dates.get(k)!>dates.get('DAY1_END')!)throw Error('MILESTONE_ORDER');
}
function validatePolicy(b:Record<string,unknown>,ref:string,old:Record<string,unknown>){
 // Only recognized decisions, each supported by explicit committee evidence. Unset is preserved; no defaults.
 const next={...old};if(b.boundary!==undefined&&b.boundary!==null){if(!['INCLUSIVE','EXCLUSIVE'].includes(String(b.boundary)))throw Error('INVALID_POLICY');next.submissionDeadlineBoundary=b.boundary}
 for(const [input,key] of [['research','researchAggregation'],['social','socialAggregation']] as const){
  const value=b[input];if(value===undefined||value===null)continue;
  if(typeof value!=='object'||Array.isArray(value))throw Error('INVALID_POLICY');const v=value as Record<string,unknown>;
  if(!['MEAN','MEDIAN','COMMITTEE'].includes(String(v.method))||!(v.quantum===null||typeof v.quantum==='string')||Object.keys(v).some(k=>k!=='method'&&k!=='quantum'))throw Error('INVALID_POLICY');
  if(typeof v.quantum==='string'){if(v.quantum.length>12)throw Error('INVALID_QUANTUM');const q=decimal(v.quantum);if(compare(q,frac(0n))<=0||compare(q,frac(1n))>0)throw Error('INVALID_QUANTUM')}
  next[key]={method:v.method,decisionRef:ref,...(typeof v.quantum==='string'?{quantum:v.quantum}:{})};
 }
 if(b.lateDays!==undefined&&b.lateDays!==null){const v=b.lateDays as Record<string,unknown>;if(typeof v!=='object'||!['CEIL_24H','FLOOR_24H'].includes(String(v.method))||!['EXCLUDE','REVIEW_REQUIRED'].includes(String(v.missing))||Object.keys(v).length!==2)throw Error('INVALID_POLICY');next.lateDaysPolicy={method:v.method,missing:v.missing,decisionRef:ref}}
 if(JSON.stringify(next)===JSON.stringify(old))throw Error('NO_CHANGES');
 return next;
}
export async function seasonSettingsAction(db:Database,p:Principal,authority:A,action:string,b:Record<string,unknown>,now=new Date()){
 const c=await context(db,p,authority),at=now.toISOString(),g=guard(c,p,authority,at),ops:Statement[]=[g.start];let target=c.rule.id,reason:string,actionCode:string;
 if(action==='milestone'){
  const ref=reference(b.reference),kind=b.kind as Kind;if(!milestoneKinds.includes(kind)||typeof b.wall!=='string'||b.version!==c.rule.version)throw Error('INVALID_MILESTONE');
  const rows=await milestones(db,c);if(rows.some(r=>r.kind===kind))throw Error('MILESTONE_EXISTS_VERSION_REQUIRED');
  const utc=localToUtc(b.wall.length===16?b.wall+':00':b.wall,c.season.timezone);dateOrder(rows,kind,utc);
  if(kind.startsWith('DAY1_')&&c.rule.event_day1&&b.wall.slice(0,10)!==c.rule.event_day1||kind.startsWith('DAY2_')&&c.rule.event_day2&&b.wall.slice(0,10)!==c.rule.event_day2)throw Error('EVENT_DAY_MISMATCH');
  target=crypto.randomUUID();ops.push(stmt('INSERT INTO milestone(id,season_id,category_id,kind,at_utc,rule_version_id,created_at) VALUES(?,?,?,?,?,?,?)',target,c.season.id,null,kind,utc,c.rule.id,at),stmt('INSERT INTO product_milestone_decision VALUES(?,?,?,?)',target,p.userId,ref,at));actionCode='MILESTONE_CONFIRMED';reason=kind;
 }else if(action==='event-dates'){
  const ref=reference(b.reference),d1=b.day1,d2=b.day2;if(typeof d1!=='string'||typeof d2!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d1)||!/^\d{4}-\d{2}-\d{2}$/.test(d2)||d2<=d1||new Date(d1).toISOString().slice(0,10)!==d1||new Date(d2).toISOString().slice(0,10)!==d2||b.revision!==c.rule.revision)throw Error('INVALID_DATES');
  // Dates are fixed before schedule or day milestones; no mutation underneath an existing schedule.
  const check=crypto.randomUUID();ops.push(stmt("INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN NOT EXISTS(SELECT 1 FROM schedule_proposal WHERE season_id=?) AND NOT EXISTS(SELECT 1 FROM milestone WHERE season_id=? AND kind LIKE 'DAY%') AND EXISTS(SELECT 1 FROM season WHERE id=? AND revision=?) THEN 1 ELSE 0 END",check,c.season.id,c.season.id,c.season.id,c.rule.revision),stmt('UPDATE season SET event_day1=?,event_day2=?,revision=revision+1 WHERE id=?',d1,d2,c.season.id),stmt('INSERT INTO product_event_date_decision VALUES(?,?,?,?,?,?,?,?)',crypto.randomUUID(),c.season.id,c.rule.revision+1,d1,d2,p.userId,ref,at),stmt('DELETE FROM write_guard WHERE id=?',check));
  // Digest reference without exposing any private contents in the audit event.
  target=c.season.id;actionCode='EVENT_DATES_CONFIRMED';reason='DECISION_'+(await sha256(ref)).slice(0,24).toUpperCase();
 }else if(action==='propose'){
  const ref=reference(b.reference);if(b.version!==c.rule.version||!await canChangeRule(db,c))throw Error('RULE_IMPACT_REVIEW_REQUIRED');
  const old=JSON.parse(c.rule.config_json),config=validatePolicy(b,ref,old);target=crypto.randomUUID();const version='review-'+target.slice(0,8),digest=await sha256(JSON.stringify([c.rule.source_digest,ref,config]));
  ops.push(stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,created_at) VALUES(?,?,?,?,?,?,?)',target,c.season.id,version,digest,JSON.stringify(config),'DRAFT',at),stmt('INSERT INTO product_rule_proposal VALUES(?,?,?,?,?,?)',target,c.season.id,c.rule.id,p.userId,ref,at));actionCode='RULE_POLICY_PROPOSED';reason='COMMITTEE_REFERENCE_RECORDED';
 }else if(action==='approve'){
  if(typeof b.id!=='string'||b.version!==c.rule.version||!await canChangeRule(db,c))throw Error('RULE_IMPACT_REVIEW_REQUIRED');
  const draft=(await db.query<{proposer_id:string}>(stmt("SELECT pp.proposer_id FROM product_rule_proposal pp JOIN rule_version r ON r.id=pp.rule_id AND r.approval_status='DRAFT' WHERE pp.rule_id=? AND pp.season_id=? AND pp.base_rule_id=?",b.id,c.season.id,c.rule.id)))[0];if(!draft||draft.proposer_id===p.userId)throw Error('INDEPENDENT_REVIEW_REQUIRED');
  const check=crypto.randomUUID();ops.push(stmt("INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN "+safeRuleSql+" AND EXISTS(SELECT 1 FROM product_rule_proposal pp JOIN rule_version r ON r.id=pp.rule_id AND r.approval_status='DRAFT' WHERE pp.rule_id=? AND pp.base_rule_id=? AND pp.proposer_id<>?) THEN 1 ELSE 0 END",check,...boundTables.map(()=>c.season.id),b.id,c.rule.id,p.userId));
  ops.push(stmt("UPDATE rule_version SET approval_status='APPROVED',approved_by=?,approved_at=? WHERE id=? AND approval_status='DRAFT'",p.userId,at,b.id));
  // Carry forward the existing milestones, with their immutable authority references.
  for(const row of await milestones(db,c)){const id=crypto.randomUUID();ops.push(stmt("INSERT INTO milestone(id,season_id,category_id,kind,at_utc,day_relative,rule_version_id,created_at) SELECT ?,season_id,category_id,kind,at_utc,day_relative,?,? FROM milestone WHERE id=?",id,b.id,at,row.id));if(row.decision_ref)ops.push(stmt("INSERT INTO product_milestone_decision SELECT ?,actor_id,decision_ref,created_at FROM product_milestone_decision WHERE milestone_id=?",id,row.id))}
  ops.push(stmt('UPDATE season_current_rule SET rule_version_id=? WHERE season_id=?',b.id,c.season.id),stmt('DELETE FROM write_guard WHERE id=?',check));target=b.id;actionCode='RULE_POLICY_APPROVED';reason='INDEPENDENT_COMMITTEE_REVIEW';
 }else throw Error('INVALID_ACTION');
 ops.push(await auditInsert({seasonId:c.season.id,epochId:c.season.epoch_id!,actorId:p.userId,action:actionCode,targetKind:'SEASON_CONFIGURATION',targetId:target,priorRevision:null,newRevision:null,reasonCode:reason,at}),g.end);await db.batch(ops);return {state:'SAVED'};
}
