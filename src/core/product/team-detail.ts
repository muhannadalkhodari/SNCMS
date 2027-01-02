import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {activeSeason} from '../season/active.ts';
import {decryptPayload,type ImportKeys} from '../registration/crypto.ts';
export async function productTeamDetail(db:Database,p:Principal,id:string,keys?:ImportKeys){
 const season=await activeSeason(db),t=(await db.query<{id:string;season_id:string;category_id:string;team_code:string;team_name:string;registration_status:string;roster_status:string;expected_size:number}>(stmt('SELECT id,season_id,category_id,team_code,coalesce(final_name,initial_name) team_name,registration_status,roster_status,expected_size FROM team WHERE id=? AND season_id=?',id,season.id)))[0];
 if(!t)throw Error('NOT_FOUND');
 const scope={seasonId:t.season_id,categoryId:t.category_id},reg=await permits(db,p,'registration.read',scope)||await permits(db,p,'registration.review',scope),finance=await permits(db,p,'finance.status',scope)||await permits(db,p,'finance.review',scope);
 if(!reg&&!finance)throw Error('NOT_FOUND');
 const payment=finance||reg?(await db.query(stmt('SELECT status,amount_minor,currency,created_at FROM payment WHERE team_id=? AND season_id=? ORDER BY review_revision DESC LIMIT 1',id,season.id)))[0]??null:null;
 const contacts=reg?await db.query(stmt('SELECT kind,channel,occurred_at FROM contact_event WHERE team_id=? AND season_id=? ORDER BY occurred_at DESC LIMIT 20',id,season.id)):[];
 const lock=reg?(await db.query<{id:string}>(stmt("SELECT id FROM roster_review WHERE team_id=? AND season_id=? AND decision='LOCKED' ORDER BY revision DESC LIMIT 1",id,season.id)))[0]:null;
 let roster:{ordinal:number;name:string;institution:string|null;grade:string|null}[]=[];
 if(lock&&keys){const records=await db.query<{id:string;ordinal:number;encrypted_member:string}>(stmt('SELECT id,ordinal,encrypted_member FROM roster_member WHERE team_id=? AND review_id=? ORDER BY ordinal',id,lock.id));
 roster=await Promise.all(records.map(async row=>{const m=await decryptPayload(keys,[season.id,id,lock.id,row.id].join(':'),row.encrypted_member) as {name?:unknown;institution?:unknown;gradeRaw?:unknown};return {ordinal:row.ordinal,name:typeof m.name==='string'?m.name:'عضو '+row.ordinal,institution:typeof m.institution==='string'?m.institution:null,grade:typeof m.gradeRaw==='string'?m.gradeRaw:null}}))}
 const inspection=await permits(db,p,'inspection.read',scope)?(await db.query(stmt('SELECT state,checked_at FROM inspection WHERE season_id=? AND team_id=? ORDER BY revision DESC LIMIT 1',season.id,id)))[0]??null:null;
 const submissions=await permits(db,p,'submission.review',scope)||await permits(db,p,'submission.read',scope)?await db.query(stmt(`SELECT s.kind,r.received_at,r.number,v.accessibility,v.deadline_status FROM submission s LEFT JOIN submission_rev r ON r.submission_id=s.id AND r.number=(SELECT MAX(number) FROM submission_rev WHERE submission_id=s.id) LEFT JOIN submission_verification v ON v.submission_rev_id=r.id AND v.revision=(SELECT MAX(revision) FROM submission_verification WHERE submission_rev_id=r.id) WHERE s.team_id=? AND s.season_id=? ORDER BY s.kind`,id,season.id)):[];
 const evaluation=await permits(db,p,'score.read',scope)?await db.query(stmt(`SELECT e.department,e.component,e.score_n,e.score_d FROM evaluation_approval e WHERE e.team_id=? AND e.season_id=? AND e.revision=(SELECT MAX(revision) FROM evaluation_approval x WHERE x.team_id=e.team_id AND x.department=e.department AND x.component=e.component AND x.rule_version_id=e.rule_version_id) AND NOT EXISTS(SELECT 1 FROM evaluation_correction_request q WHERE q.prior_approval_id=e.id AND q.closed_at IS NULL)`,id,season.id)):[];
 return {name:t.team_name,code:t.team_code,expectedSize:t.expected_size,registration:t.registration_status,rosterState:t.roster_status,payment,contacts,roster,inspection,submissions,evaluation};
}
