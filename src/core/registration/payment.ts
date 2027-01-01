import {stmt,type Database,type Statement} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
type Team={id:string;season_id:string;category_id:string};
export type PaymentStatus='PENDING'|'CONFIRMED'|'EXCEPTION'|'REVERSED';
type Current={review_revision:number;status:PaymentStatus;amount_minor:number|null;currency:string|null};
async function teamById(db:Database,id:string){return (await db.query<Team>(stmt('SELECT id,season_id,category_id FROM team WHERE id=?',id)))[0]??null}
async function current(db:Database,team:Team){return (await db.query<Current>(stmt('SELECT review_revision,status,amount_minor,currency FROM payment WHERE team_id=? AND season_id=? ORDER BY review_revision DESC LIMIT 1',team.id,team.season_id)))[0]??null;}
export async function hasVerifiedPayment(db:Database,teamId:string,seasonId:string){
  const row=(await db.query<{status:PaymentStatus}>(stmt('SELECT status FROM payment WHERE team_id=? AND season_id=? ORDER BY review_revision DESC LIMIT 1',teamId,seasonId)))[0];return row?.status==='CONFIRMED'||row?.status==='EXCEPTION';
}
function guard(team:Team,p:Principal,epochId:string,at:string,roles:string[],extraSql='1=1',args:readonly (string|number|null)[]=[]){
  const id=crypto.randomUUID();
  const roleArgs=roles.map(()=>'?').join(',');
  return {check:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(
    SELECT 1 FROM team t JOIN authority_epoch e ON e.season_id=t.season_id
    JOIN role_assignment ra ON ra.season_id=t.season_id AND ra.user_id=? JOIN session s ON s.id=? AND s.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id
    WHERE t.id=? AND t.season_id=? AND t.category_id=? AND e.id=? AND e.state='ACTIVE'
    AND ra.role_code IN(${roleArgs}) AND ra.state='ACTIVE' AND ra.task_id IS NULL AND (ra.category_id IS NULL OR ra.category_id=t.category_id)
    AND (ra.valid_until IS NULL OR ra.valid_until>?) AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE' AND (${extraSql})) THEN 1 ELSE 0 END`,id,p.userId,p.sessionId,team.id,team.season_id,team.category_id,epochId,...roles,at,at,...args),finish:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
/** Manual finance evidence only. No charging, messaging or provider call. */
export async function recordPayment(db:Database,p:Principal,input:{teamId:string;epochId:string;expectedRevision:number;status:PaymentStatus;amountMinor:number|null;currency:string|null;evidenceRef:string|null;reasonCode:string},now=new Date()){
  const team=await teamById(db,input.teamId);if(!team||!await permits(db,p,'finance.review',{seasonId:team.season_id,categoryId:team.category_id},now))throw Error('NOT_FOUND');
  if(input.status==='EXCEPTION'&&!await permits(db,p,'season.configure',{seasonId:team.season_id,categoryId:team.category_id},now))throw Error('EXCEPTION_REQUIRES_SEASON_ADMIN');
  const old=await current(db,team);if((old?.review_revision??0)!==input.expectedRevision)throw Error('STALE_PAYMENT');
  if(input.amountMinor!==null&&(!Number.isSafeInteger(input.amountMinor)||input.amountMinor<0))throw Error('INVALID_AMOUNT');
  if(input.currency!==null&&!/^[A-Z]{3}$/.test(input.currency))throw Error('INVALID_CURRENCY');
  if((input.amountMinor===null)!==(input.currency===null))throw Error('INCOMPLETE_AMOUNT');
  if(input.evidenceRef!==null&&!/^[A-Za-z0-9_-]{1,120}$/.test(input.evidenceRef))throw Error('INVALID_EVIDENCE_REF');
  if(!['PENDING','CONFIRMED','EXCEPTION','REVERSED'].includes(input.status))throw Error('INVALID_PAYMENT_STATUS');
  if(input.status==='CONFIRMED'&&(input.amountMinor===null||!input.currency||!input.evidenceRef))throw Error('CONFIRMATION_REQUIRES_EVIDENCE');
  if(input.status==='REVERSED'&&(!old||!['CONFIRMED','EXCEPTION'].includes(old.status)))throw Error('REVERSAL_REQUIRES_CONFIRMATION');
  if(old&&['CONFIRMED','EXCEPTION'].includes(old.status)&&input.status!=='REVERSED')throw Error('REVERSE_BEFORE_CORRECTION');
  const at=now.toISOString(),id=crypto.randomUUID(),revision=input.expectedRevision+1;
  const g=guard(team,p,input.epochId,at,input.status==='EXCEPTION'?['SEASON_ADMIN']:['FINANCE','SEASON_ADMIN'],'COALESCE((SELECT MAX(review_revision) FROM payment WHERE team_id=t.id),0)=?',[input.expectedRevision]);
  const audit=await auditInsert({seasonId:team.season_id,epochId:input.epochId,actorId:p.userId,action:'PAYMENT_RECORD',targetKind:'TEAM',targetId:team.id,priorRevision:input.expectedRevision,newRevision:revision,reasonCode:input.reasonCode,at});
  await db.batch([g.check,stmt('INSERT INTO payment(id,season_id,team_id,review_revision,status,amount_minor,currency,evidence_ref,reason_code,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,team.season_id,team.id,revision,input.status,input.amountMinor,input.currency,input.evidenceRef,input.reasonCode,p.userId,at),audit,g.finish]);
  return {id,revision,status:input.status};
}
export type ContactKind='FEE_INFO_SENT'|'FORM2_LINK_SENT'|'FOLLOWUP_NEEDED'|'CONTACT_VERIFIED';
export async function recordManualContact(db:Database,p:Principal,input:{teamId:string;epochId:string;kind:ContactKind;channel:'WHATSAPP'|'EMAIL'|'PHONE'|'IN_PERSON'|'OTHER';occurredAt:string},now=new Date()){
  const team=await teamById(db,input.teamId);if(!team||!await permits(db,p,'registration.write',{seasonId:team.season_id,categoryId:team.category_id},now))throw Error('NOT_FOUND');
  if(!['FEE_INFO_SENT','FORM2_LINK_SENT','FOLLOWUP_NEEDED','CONTACT_VERIFIED'].includes(input.kind)||!['WHATSAPP','EMAIL','PHONE','IN_PERSON','OTHER'].includes(input.channel))throw Error('INVALID_CONTACT');
  if(Number.isNaN(Date.parse(input.occurredAt))||new Date(input.occurredAt).toISOString()!==input.occurredAt||Date.parse(input.occurredAt)>now.getTime())throw Error('INVALID_CONTACT_TIME');
  if(input.kind==='FORM2_LINK_SENT'&&!await hasVerifiedPayment(db,team.id,team.season_id))throw Error('PAYMENT_REQUIRED');
  const at=now.toISOString(),id=crypto.randomUUID();
  const condition=input.kind==='FORM2_LINK_SENT'?"(SELECT status FROM payment WHERE team_id=t.id ORDER BY review_revision DESC LIMIT 1) IN('CONFIRMED','EXCEPTION')":'1=1';
  const g=guard(team,p,input.epochId,at,['REGISTRATION'],condition);
  const commands:Statement[]=[g.check,stmt('INSERT INTO contact_event(id,season_id,team_id,kind,channel,actor_id,occurred_at,created_at) VALUES(?,?,?,?,?,?,?,?)',id,team.season_id,team.id,input.kind,input.channel,p.userId,input.occurredAt,at),await auditInsert({seasonId:team.season_id,epochId:input.epochId,actorId:p.userId,action:'MANUAL_CONTACT_RECORD',targetKind:'TEAM',targetId:team.id,priorRevision:null,newRevision:null,reasonCode:input.kind,at}),g.finish];
  await db.batch(commands);return id;
}
