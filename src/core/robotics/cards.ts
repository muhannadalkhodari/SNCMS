import {clockEvents} from './timing.ts';
import {stmt,type Database} from '../db/port.ts';
import {sha256} from '../auth/crypto.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {auditInsert} from '../access/audit.ts';
import {parseCard,validateCard} from './card-payload.ts';
import type {RobotCategory} from './animals.ts';
import type {RoundKind,RobotSlot,DrawCleanupPiece} from './cleanup.ts';
type Assignment={id:string;task_id:string;user_id:string;role:'SINGLE'|'A'|'B';season_id:string;category_id:string;attempt_id:string;round_id:string;draw_id:string;rule_version_id:string;epoch_id:string;state:string;kind:RoundKind;code:RobotCategory;authority:'LOCAL'|'CLOUD'};
export type CardRevision={id:string;card_id:string;num:number;state:'DRAFT'|'SUBMITTED';shared_json:string;team_json:string;digest:string;shared_hash:string;client_command_uuid:string;author_id:string;epoch_id:string};
async function assignment(db:Database,p:Principal,taskId:string){
 const a=(await db.query<Assignment>(stmt(`SELECT j.id,j.task_id,j.user_id,j.role,j.season_id,j.category_id,j.attempt_id,a.round_id,a.draw_id,a.rule_version_id,a.epoch_id,a.state,r.kind,c.code,e.authority
 FROM round_judge_assignment j JOIN round_attempt a ON a.id=j.attempt_id AND a.season_id=j.season_id AND a.category_id=j.category_id JOIN round r ON r.id=a.round_id AND r.season_id=a.season_id JOIN category c ON c.id=a.category_id AND c.season_id=a.season_id JOIN authority_epoch e ON e.id=a.epoch_id AND e.season_id=a.season_id
 WHERE j.task_id=? AND j.user_id=? AND j.state='ACTIVE' AND a.state<>'VOID' AND e.state='ACTIVE'`,taskId,p.userId)))[0];
 if(!a||!await permits(db,p,'robotics.submit',{seasonId:a.season_id,categoryId:a.category_id,taskId:a.task_id}))throw Error('NOT_FOUND');return a;
}
function allowedSlots(a:Assignment):RobotSlot[]{return a.role==='SINGLE'?(a.kind==='SKILLS'||a.kind==='TIE_BREAK'?['SOLO']:['A','B']):[a.role]}
async function drawPieces(db:Database,a:Assignment){
 const rows=await db.query<{piece_code:string;kind:'FIRE'|'WASTE'|'BROWN';position_code:string}>(stmt('SELECT p.piece_code,p.kind,f.code position_code FROM draw_piece p JOIN field_position f ON f.id=p.position_id WHERE p.draw_id=? ORDER BY p.piece_code',a.draw_id));
 return rows.map(r=>({pieceCode:r.piece_code,kind:r.kind,positionCode:r.position_code}));
}
async function cardHead(db:Database,a:Assignment){
 const card=(await db.query<{id:string}>(stmt('SELECT id FROM judge_card WHERE assignment_id=? AND attempt_id=?',a.id,a.attempt_id)))[0];
 const head=card?(await db.query<CardRevision>(stmt('SELECT * FROM judge_card_rev WHERE card_id=? ORDER BY num DESC LIMIT 1',card.id)))[0]:undefined;
 return {card,head};
}
export async function readOwnCard(db:Database,p:Principal,taskId:string){
 const a=await assignment(db,p,taskId),draw=await drawPieces(db,a),{head}=await cardHead(db,a);
 const teams=await db.query<{slot:string;team_code:string;team_name:string}>(stmt('SELECT rs.slot,t.team_code,coalesce(t.final_name,t.initial_name) team_name FROM round_slot rs JOIN team t ON t.id=rs.team_id AND t.season_id=rs.season_id WHERE rs.round_id=? ORDER BY rs.slot',a.round_id));
 return {teams,taskId:a.task_id,attemptId:a.attempt_id,drawId:a.draw_id,ruleVersionId:a.rule_version_id,epochId:a.epoch_id,category:a.code,kind:a.kind,attemptState:a.state,role:a.role,allowedSlots:allowedSlots(a),draw,
 clock:await clockEvents(db,a.attempt_id),serverNow:new Date().toISOString(),revision:head?.num??0,state:head?.state??null,payload:head?{shared:JSON.parse(head.shared_json),teams:JSON.parse(head.team_json)}:null};
}
export interface CardCommand{taskId:string;attemptId:string;epochId:string;ruleVersionId:string;drawId:string;expectedRevision:number;commandUuid:string;state:'DRAFT'|'SUBMITTED';payload:unknown}
export async function writeOwnCard(db:Database,p:Principal,input:CardCommand,authority:'LOCAL'|'CLOUD',now=new Date()){
 const a=await assignment(db,p,input.taskId);
 if(a.attempt_id!==input.attemptId||a.epoch_id!==input.epochId||a.rule_version_id!==input.ruleVersionId||a.draw_id!==input.drawId||a.authority!==authority)throw Error('STALE_CARD_CONTEXT');
 if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||!/^[a-f0-9-]{36}$/i.test(input.commandUuid)||!['DRAFT','SUBMITTED'].includes(input.state))throw Error('CARD_COMMAND_INVALID');
 const payload=parseCard(input.payload),draw=(await drawPieces(db,a)).filter(p=>p.kind!=='BROWN') as DrawCleanupPiece[];
 const preview=validateCard(payload,a.code,a.kind,draw,allowedSlots(a));
 const sharedJson=JSON.stringify(payload.shared),teamJson=JSON.stringify(payload.teams),sharedHash=await sha256(sharedJson);
 const digest=await sha256(JSON.stringify([a.id,a.attempt_id,a.epoch_id,a.rule_version_id,a.draw_id,input.expectedRevision,input.state,sharedJson,teamJson]));
 const receipt=async()=>{const match=(await db.query<CardRevision>(stmt('SELECT * FROM judge_card_rev WHERE author_id=? AND epoch_id=? AND client_command_uuid=?',p.userId,a.epoch_id,input.commandUuid)))[0];if(!match)return null;if(match.digest!==digest)throw Error('CARD_COMMAND_CONFLICT');return {revisionId:match.id,revision:match.num,state:match.state,digest:match.digest,replayed:true,preview}};
 const existing=await receipt();if(existing)return existing;
 if(a.state!=='RUNNING'&&a.state!=='ENDED'||input.state==='SUBMITTED'&&a.state!=='ENDED')throw Error('ATTEMPT_STATE_REVIEW');
 const approved=(await db.query<{id:string}>(stmt('SELECT id FROM round_approval WHERE attempt_id=? ORDER BY revision DESC LIMIT 1',a.attempt_id)))[0];
 if(approved&&!(await db.query(stmt("SELECT id FROM round_correction_request WHERE attempt_id=? AND prior_approval_id=? AND state='OPEN'",a.attempt_id,approved.id))).length)throw Error('CORRECTION_REQUIRED');
 const {card,head}=await cardHead(db,a);
 if((head?.num??0)!==input.expectedRevision)throw Error('STALE_CARD_REVISION');
 const cardId=card?.id??crypto.randomUUID(),id=crypto.randomUUID(),guard=crypto.randomUUID(),at=now.toISOString(),num=input.expectedRevision+1;
 const commands=[
  stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(
    SELECT 1 FROM round_judge_assignment j JOIN round_attempt a ON a.id=j.attempt_id JOIN scoped_task t ON t.id=j.task_id
    JOIN authority_epoch e ON e.id=a.epoch_id AND e.season_id=a.season_id
    JOIN role_assignment r ON r.user_id=j.user_id AND r.task_id=j.task_id AND r.season_id=j.season_id AND r.category_id=j.category_id
    JOIN session s ON s.user_id=j.user_id AND s.id=? JOIN user_account u ON u.id=j.user_id
    WHERE j.id=? AND j.user_id=? AND j.state='ACTIVE' AND t.state='ACTIVE' AND t.assigned_user_id=j.user_id AND r.role_code='ROBOTICS_JUDGE' AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?)
    AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE' AND e.state='ACTIVE' AND e.authority=? AND a.state IN('RUNNING','ENDED') AND (?='DRAFT' OR a.state='ENDED')
    AND (NOT EXISTS(SELECT 1 FROM round_approval p WHERE p.attempt_id=a.id) OR EXISTS(SELECT 1 FROM round_correction_request q WHERE q.attempt_id=a.id AND q.state='OPEN' AND q.prior_approval_id=(SELECT id FROM round_approval p WHERE p.attempt_id=a.id ORDER BY p.revision DESC LIMIT 1)))
    AND COALESCE((SELECT MAX(v.num) FROM judge_card c JOIN judge_card_rev v ON v.card_id=c.id WHERE c.assignment_id=j.id),0)=?
  ) THEN 1 ELSE 0 END`,guard,p.sessionId,a.id,p.userId,at,at,authority,input.state,input.expectedRevision),
  ...(!card?[stmt('INSERT INTO judge_card(id,assignment_id,attempt_id,created_at) VALUES(?,?,?,?)',cardId,a.id,a.attempt_id,at)]:[]),
  stmt('INSERT INTO judge_card_rev(id,card_id,num,author_id,epoch_id,client_command_uuid,state,source,shared_json,shared_hash,team_json,digest,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',id,cardId,num,p.userId,a.epoch_id,input.commandUuid,input.state,'DIGITAL',sharedJson,sharedHash,teamJson,digest,at),
  await auditInsert({seasonId:a.season_id,epochId:a.epoch_id,actorId:p.userId,action:'JUDGE_CARD_'+input.state,targetKind:'ROUND_ATTEMPT',targetId:a.attempt_id,priorRevision:input.expectedRevision,newRevision:num,reasonCode:'JUDGE_CARD_ACK',at}),
  stmt('DELETE FROM write_guard WHERE id=?',guard)
 ];
 try{await db.batch(commands)}catch{const again=await receipt();if(again)return again;throw Error('CARD_REVISION_CONFLICT')}
 return {revisionId:id,revision:num,state:input.state,digest,replayed:false,preview};
}
