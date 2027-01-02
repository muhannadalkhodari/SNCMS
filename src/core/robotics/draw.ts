import {regularRankingInputs,resolveTieBreaks} from './tie-breaks.ts';
import {sha256} from '../auth/crypto.ts';
import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {revokeAttemptStaffStatements} from './staff.ts';
import {auditInsert} from '../access/audit.ts';
export interface Position {code:string;group:'SEA'|'FOREST'|'RIVER'|'MOUNTAIN';xMm:number;yMm:number}
export const field2027:readonly Position[]=[
 ...[125,325,525,725,925].map((y,i)=>({code:'S'+(i+1),group:'SEA' as const,xMm:75,yMm:y})),
 ...[[275,125],[875,125],[275,325],[475,325],[675,325],[875,325],[275,525],[475,525],[675,525],[875,525]].map(([x,y],i)=>({code:'F'+(i+1),group:'FOREST' as const,xMm:x!,yMm:y!})),
 ...[[1275,125],[1275,325],[1875,525],[1675,725],[1875,725],[1875,925],[2075,925]].map(([x,y],i)=>({code:'R'+(i+1),group:'RIVER' as const,xMm:x!,yMm:y!})),
 {code:'M1',group:'MOUNTAIN',xMm:575,yMm:75}
];
type IndexSource=(n:number)=>number;
export function secureIndex(n:number){
 if(!Number.isSafeInteger(n)||n<1||n>0x1_0000_0000)throw Error('INVALID_DRAW_RANGE');
 const ceiling=Math.floor(0x1_0000_0000/n)*n;
 while(true){const value=crypto.getRandomValues(new Uint32Array(1))[0]!;if(value<ceiling)return value%n}
}
function choose(items:Position[],count:number,next:IndexSource){
 const copy=[...items].sort((a,b)=>a.code.localeCompare(b.code,undefined,{numeric:true}));const picked:Position[]=[];
 while(picked.length<count){const index=next(copy.length);if(!Number.isInteger(index)||index<0||index>=copy.length)throw Error('INVALID_RANDOM_INDEX');picked.push(copy.splice(index,1)[0]!);}
 return picked.sort((a,b)=>a.code.localeCompare(b.code,undefined,{numeric:true}));
}
export function generateDraw(positions:readonly Position[],category:'SCHOOL'|'UNI',next:IndexSource=secureIndex){
 const by=(g:Position['group'])=>positions.filter(p=>p.group===g);
 if(new Set(positions.map(p=>p.code)).size!==positions.length||by('SEA').length!==5||by('FOREST').length!==10||by('RIVER').length!==7||by('MOUNTAIN').length!==1||by('MOUNTAIN')[0]?.code!=='M1')throw Error('FIELD_LAYOUT_REVIEW_REQUIRED');
 if(category!=='SCHOOL'&&category!=='UNI')throw Error('INVALID_CATEGORY');
 const fires=choose(by('FOREST'),3,next),sea=choose(by('SEA'),1,next),river=choose(by('RIVER'),2,next);
 return [...fires.map((position,i)=>({pieceCode:'FIRE'+(i+1),kind:'FIRE' as const,positionCode:position.code})),...[...sea,...river].map((position,i)=>({pieceCode:'WASTE'+(i+1),kind:'WASTE' as const,positionCode:position.code})),...(category==='UNI'?[{pieceCode:'BROWN1',kind:'BROWN' as const,positionCode:'M1'}]:[])];
}
/** Digitally verified coordinates only; field print is a separate operational acceptance gate. */
export async function registerField2027(db:Database,now=new Date().toISOString()){
 const id=crypto.randomUUID(),version='SNC2027-DIGITAL-v1',digest=await sha256(JSON.stringify(field2027));
 await db.batch([stmt('INSERT INTO field_layout(id,version,digest,width_mm,height_mm,verification_state,created_at) VALUES(?,?,?,?,?,?,?)',id,version,digest,2362,1143,'DIGITAL_VERIFIED',now),...field2027.map(p=>stmt('INSERT INTO field_position(id,layout_id,code,group_code,x_mm,y_mm) VALUES(?,?,?,?,?,?)',crypto.randomUUID(),id,p.code,p.group,p.xMm,p.yMm))]);
 return {id,version,digest};
}
type RoundRow={id:string;season_id:string;category_id:string;code:'SCHOOL'|'UNI';state:string;kind:string;rule_version_id:string;config_json:string};
async function getRound(db:Database,id:string){
 return (await db.query<RoundRow>(stmt(`SELECT r.id,r.season_id,r.category_id,c.code,r.state,r.kind,cr.rule_version_id,rv.config_json FROM round r JOIN category c ON c.id=r.category_id AND c.season_id=r.season_id
 JOIN season_current_rule cr ON cr.season_id=r.season_id JOIN rule_version rv ON rv.id=cr.rule_version_id AND rv.season_id=cr.season_id
 JOIN schedule_slot sl ON sl.id=r.schedule_slot_id AND sl.season_id=r.season_id JOIN schedule_proposal sp ON sp.id=sl.proposal_id AND sp.season_id=r.season_id WHERE r.id=? AND sp.status='APPROVED' AND sp.rule_version_id=rv.id AND sl.state='ACTIVE'`,id)))[0]??null;
}
async function authorize(db:Database,p:Principal,r:RoundRow,taskId:string,role:'ROBOTICS_JUDGE'|'COMPETITION_CHIEF',now:Date){
 const link=(await db.query(stmt('SELECT task_id FROM round_task_link WHERE task_id=? AND season_id=? AND category_id=? AND round_id=?',taskId,r.season_id,r.category_id,r.id)))[0];
 if(!link||!await permits(db,p,role==='ROBOTICS_JUDGE'?'robotics.observe':'robotics.approve',{seasonId:r.season_id,categoryId:r.category_id,taskId},now))throw Error('NOT_FOUND');
}
function guard(r:RoundRow,p:Principal,taskId:string,role:string,epochId:string,authority:'LOCAL'|'CLOUD',at:string,extra:string,args:readonly (string|number|null)[]){
 const id=crypto.randomUUID();
 return {begin:stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(
 SELECT 1 FROM round r JOIN round_task_link l ON l.round_id=r.id AND l.season_id=r.season_id AND l.category_id=r.category_id
 JOIN scoped_task t ON t.id=l.task_id AND t.season_id=l.season_id AND t.category_id=l.category_id
 JOIN season_current_rule cr ON cr.season_id=r.season_id AND cr.rule_version_id=? JOIN authority_epoch e ON e.season_id=r.season_id
 JOIN role_assignment ra ON ra.season_id=r.season_id AND ra.category_id=r.category_id AND ra.task_id=t.id AND ra.user_id=?
 JOIN session s ON s.id=? AND s.user_id=ra.user_id JOIN user_account u ON u.id=ra.user_id
 WHERE r.id=? AND r.season_id=? AND r.category_id=? AND t.id=? AND t.state='ACTIVE' AND t.kind='ROBOTICS'
 AND ra.role_code=? AND ra.state='ACTIVE' AND (ra.valid_until IS NULL OR ra.valid_until>?) AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE'
 AND e.id=? AND e.authority=? AND e.state='ACTIVE' AND (ra.role_code='COMPETITION_CHIEF' OR t.assigned_user_id=ra.user_id) AND (${extra})) THEN 1 ELSE 0 END`,id,r.rule_version_id,p.userId,p.sessionId,r.id,r.season_id,r.category_id,taskId,role,at,at,epochId,authority,...args),end:stmt('DELETE FROM write_guard WHERE id=?',id)};
}
export async function persistDraw(db:Database,p:Principal,input:{roundId:string;taskId:string;epochId:string;layoutId:string},authority:'LOCAL'|'CLOUD',now=new Date()){
 const r=await getRound(db,input.roundId);if(!r)throw Error('NOT_FOUND');await authorize(db,p,r,input.taskId,'ROBOTICS_JUDGE',now);
 if(!['PLANNED','READY'].includes(r.state))throw Error('ROUND_NOT_READY');
 if((JSON.parse(r.config_json) as {fieldLayoutId?:unknown}).fieldLayoutId!==input.layoutId)throw Error('LAYOUT_VERSION_REVIEW_REQUIRED');
 const layout=(await db.query<{id:string;verification_state:string}>(stmt('SELECT id,verification_state FROM field_layout WHERE id=?',input.layoutId)))[0];if(!layout)throw Error('FIELD_LAYOUT_REQUIRED');
 const rows=await db.query<{id:string;code:string;group_code:Position['group'];x_mm:number;y_mm:number}>(stmt('SELECT id,code,group_code,x_mm,y_mm FROM field_position WHERE layout_id=? ORDER BY code',layout.id));
 const positions=rows.map(x=>({code:x.code,group:x.group_code,xMm:x.x_mm,yMm:x.y_mm}));
 const tie=r.kind==='TIE_BREAK'?(await db.query<{id:string;layout_id:string|null;positions_digest:string|null;pieces_json:string|null}>(stmt("SELECT b.id,d.layout_id,d.positions_digest,d.pieces_json FROM tie_break_entry en JOIN tie_break_batch b ON b.id=en.batch_id JOIN schedule_proposal sp ON sp.id=b.proposal_id AND sp.status='APPROVED' LEFT JOIN tie_break_draw d ON d.batch_id=b.id WHERE en.round_id=? AND b.rule_version_id=?",r.id,r.rule_version_id)))[0]:null;
 if(r.kind==='TIE_BREAK'&&!tie)throw Error('TIE_BREAK_GROUP_REQUIRED');
 let tieAudit:number|null=null;
 if(tie){tieAudit=(await db.query<{n:number}>(stmt('SELECT COUNT(*) n FROM audit_event WHERE season_id=?',r.season_id)))[0]!.n;const s={seasonId:r.season_id,categoryId:r.category_id,ruleVersionId:r.rule_version_id,epochId:input.epochId},resolved=await resolveTieBreaks(db,s,r.code,await regularRankingInputs(db,s));if(!resolved.candidates.some(c=>c.batchId===tie.id&&c.state==='IN_PROGRESS'))throw Error('TIE_BREAK_GROUP_CHANGED')}
 let pieces=generateDraw(positions,r.code);if(tie?.pieces_json){if(tie.layout_id!==layout.id)throw Error('TIE_BREAK_LAYOUT_CONFLICT');pieces=JSON.parse(tie.pieces_json) as typeof pieces;if(await sha256(JSON.stringify(pieces))!==tie.positions_digest||pieces.some(x=>!rows.some(y=>y.code===x.positionCode)))throw Error('TIE_BREAK_DRAW_CONFLICT')}
 const digest=await sha256(JSON.stringify(pieces)),id=crypto.randomUUID(),attemptId=crypto.randomUUID(),at=now.toISOString(),g=guard(r,p,input.taskId,'ROBOTICS_JUDGE',input.epochId,authority,at,"r.state IN('PLANNED','READY') AND NOT EXISTS(SELECT 1 FROM draw WHERE round_id=r.id) AND (? IS NULL OR (SELECT COUNT(*) FROM audit_event WHERE season_id=r.season_id)=?)",[tieAudit,tieAudit]);
 const tieGuard=crypto.randomUUID(),tieOps=tie?[stmt('INSERT OR IGNORE INTO tie_break_draw VALUES(?,?,?,?,?)',tie.id,layout.id,digest,JSON.stringify(pieces),at),stmt('INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM tie_break_draw WHERE batch_id=? AND layout_id=? AND positions_digest=?) THEN 1 ELSE 0 END',tieGuard,tie.id,layout.id,digest),stmt('DELETE FROM write_guard WHERE id=?',tieGuard)]:[];
 await db.batch([g.begin,...tieOps,stmt('INSERT INTO draw(id,season_id,category_id,round_id,layout_id,rule_version_id,positions_digest,drawn_by,drawn_at) VALUES(?,?,?,?,?,?,?,?,?)',id,r.season_id,r.category_id,r.id,layout.id,r.rule_version_id,digest,p.userId,at),...pieces.map(piece=>stmt('INSERT INTO draw_piece(id,draw_id,piece_code,position_id,kind) VALUES(?,?,?,?,?)',crypto.randomUUID(),id,piece.pieceCode,rows.find(x=>x.code===piece.positionCode)!.id,piece.kind)),stmt('INSERT INTO draw_seal(draw_id,sealed_at) VALUES(?,?)',id,at),stmt('INSERT INTO round_attempt(id,season_id,category_id,round_id,draw_id,rule_version_id,epoch_id,attempt_no,state,judges_mode,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',attemptId,r.season_id,r.category_id,r.id,id,r.rule_version_id,input.epochId,1,'PLANNED','UNASSIGNED',at),await auditInsert({seasonId:r.season_id,epochId:input.epochId,actorId:p.userId,action:'ROUND_DRAW',targetKind:'ROUND',targetId:r.id,priorRevision:null,newRevision:1,reasonCode:'DRAW_PERSISTED',at}),g.end]);
 return {drawId:id,attemptId,digest,pieces};
}
export async function retryRound(db:Database,p:Principal,input:{roundId:string;taskId:string;epochId:string;expectedAttemptId:string;reasonCode:string},authority:'LOCAL'|'CLOUD',now=new Date()){
 const r=await getRound(db,input.roundId);if(!r)throw Error('NOT_FOUND');await authorize(db,p,r,input.taskId,'COMPETITION_CHIEF',now);
 const prior=(await db.query<{id:string;draw_id:string;attempt_no:number;rule_version_id:string;epoch_id:string}>(stmt("SELECT id,draw_id,attempt_no,rule_version_id,epoch_id FROM round_attempt WHERE round_id=? AND state<>'VOID'",r.id)))[0];
 if(!prior||prior.id!==input.expectedAttemptId||prior.rule_version_id!==r.rule_version_id||prior.epoch_id!==input.epochId)throw Error('STALE_ATTEMPT');
 if(!/^[A-Z][A-Z0-9_]{2,63}$/.test(input.reasonCode))throw Error('REASON_REQUIRED');
 if((await db.query(stmt('SELECT id FROM round_approval WHERE attempt_id=? LIMIT 1',prior.id))).length)throw Error('APPROVED_ROUND_CORRECTION_REQUIRED');
 const id=crypto.randomUUID(),at=now.toISOString(),g=guard(r,p,input.taskId,'COMPETITION_CHIEF',input.epochId,authority,at,"EXISTS(SELECT 1 FROM round_attempt x WHERE x.id=? AND x.round_id=r.id AND x.state<>'VOID' AND NOT EXISTS(SELECT 1 FROM round_approval z WHERE z.attempt_id=x.id))",[prior.id]);
 await db.batch([g.begin,...revokeAttemptStaffStatements(prior.id),stmt("UPDATE round_attempt SET state='VOID',void_reason=?,revision=revision+1 WHERE id=? AND state<>'VOID'",input.reasonCode,prior.id),stmt('INSERT INTO round_attempt(id,season_id,category_id,round_id,draw_id,rule_version_id,epoch_id,attempt_no,state,judges_mode,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,r.season_id,r.category_id,r.id,prior.draw_id,r.rule_version_id,input.epochId,prior.attempt_no+1,'PLANNED','UNASSIGNED',at),stmt("UPDATE round SET state='PLANNED' WHERE id=?",r.id),await auditInsert({seasonId:r.season_id,epochId:input.epochId,actorId:p.userId,action:'ROUND_RETRY',targetKind:'ROUND',targetId:r.id,priorRevision:prior.attempt_no,newRevision:prior.attempt_no+1,reasonCode:input.reasonCode,at}),g.end]);
 return {attemptId:id,drawId:prior.draw_id,attemptNo:prior.attempt_no+1};
}
