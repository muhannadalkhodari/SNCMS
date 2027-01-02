import {stmt,type Database,type DbValue} from '../db/port.ts';
import {sha256} from '../auth/crypto.ts';
import {transferTables} from './authority.ts';
type Row=Record<string,DbValue>;
const canonical=(r:Row)=>JSON.stringify(Object.fromEntries(Object.keys(r).sort().map(k=>[k,r[k]!])));
// Preserve facts and accepted mark revisions exactly. Mutable heads may advance but not disappear or regress.
const immutable=new Set<string>(['audit_event','registration_response','roster_review','roster_member','supervisor_assignment','payment','contact_event','consent_record','submission_rev','submission_verification','attendance','inspection','field_layout','field_position','draw','draw_piece','draw_seal','judge_card_rev','shared_match_rev','match_card_ref','round_approval','round_score_rev','evaluation_card_rev','evaluation_approval','evaluation_approval_ref','phase_announcement','round_announcement','appeal','appeal_decision','internal_notice','conduct_event','result_snapshot','result_approval','result_closure','result_publication','authority_handoff','handoff_receipt','paper_manifest','paper_page','paper_scan','paper_review','paper_commit','volunteer_application','volunteer_review','volunteer_shift','volunteer_assignment','volunteer_event','skills_entry','certificate_batch','certificate_entry','certificate_approval','round_timing_event','private_product_evidence','roster_review_evidence','product_schedule_edit','product_skills_reservation','team_withdrawal','support_reservation','tie_break_batch','tie_break_entry','tie_break_draw']);
/** Validate returned isolated staging DB without overwriting or reactivating previous database. */
export async function reconcileReturn(previous:Database,staging:Database,seasonId:string,expectedEpochId:string){
 const old=(await previous.query<{id:string;epoch_no:number;state:string}>(stmt('SELECT id,epoch_no,state FROM authority_epoch WHERE season_id=? ORDER BY epoch_no DESC LIMIT 1',seasonId)))[0];
 const next=(await staging.query<{id:string;epoch_no:number;authority:string;state:string}>(stmt('SELECT id,epoch_no,authority,state FROM authority_epoch WHERE season_id=? ORDER BY epoch_no DESC LIMIT 1',seasonId)))[0];
 if(!old||old.state!=='CLOSED'||!next||next.id!==expectedEpochId||next.state!=='ACTIVE'||next.epoch_no<=old.epoch_no)throw Error('RECONCILE_EPOCH');
 if((await previous.query(stmt("SELECT id FROM authority_epoch WHERE season_id=? AND state='ACTIVE'",seasonId))).length)throw Error('PREVIOUS_NOT_FROZEN');
 const chain=await staging.query<{prior_epoch_id:string;next_epoch_id:string;next_epoch_no:number}>(stmt('SELECT prior_epoch_id,next_epoch_id,next_epoch_no FROM authority_handoff WHERE season_id=? AND next_epoch_no>? ORDER BY next_epoch_no',seasonId,old.epoch_no));
 let id=old.id,n=old.epoch_no;for(const h of chain){if(h.prior_epoch_id!==id||h.next_epoch_no!==n+1)throw Error('RECONCILE_CHAIN');id=h.next_epoch_id;n=h.next_epoch_no}
 if(id!==next.id||n!==next.epoch_no)throw Error('RECONCILE_CHAIN');
 const counts:Record<string,{prior:number;returned:number}>={};
 for(const table of transferTables){
  const a=await previous.query<Row>(stmt('SELECT * FROM '+table)),b=await staging.query<Row>(stmt('SELECT * FROM '+table));counts[table]={prior:a.length,returned:b.length};
  if(immutable.has(table)){const records=new Set(b.map(canonical));if(a.some(r=>!records.has(canonical(r))))throw Error('HISTORY_DIVERGENCE:'+table)}
  else{const pk=(await previous.query<{name:string;pk:number}>(stmt('PRAGMA table_info('+table+')'))).filter(c=>c.pk>0).sort((a,b)=>a.pk-b.pk).map(c=>c.name);
   if(!pk.length)throw Error('RECONCILE_KEY_SCOPE');const key=(r:Row)=>JSON.stringify(pk.map(k=>r[k])),m=new Map(b.map(r=>[key(r),r]));
   for(const row of a){const r=m.get(key(row));if(!r)throw Error('RECORD_MISSING:'+table);if(typeof row.revision==='number'&&(typeof r.revision!=='number'||r.revision<row.revision))throw Error('REVISION_REGRESSION:'+table);if(typeof row.revision==='number'&&r.revision===row.revision&&canonical(row)!==canonical(r))throw Error('SAME_REVISION_CONFLICT:'+table);}
  }
 }
 return {seasonId,priorEpoch:old.epoch_no,nextEpoch:next.epoch_no,counts,reportDigest:await sha256(JSON.stringify([seasonId,old.id,next.id,counts])),status:'VERIFIED_STAGING' as const};
}
