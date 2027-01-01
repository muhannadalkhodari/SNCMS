import {stmt,type Database} from '../db/port.ts';
import type {Principal} from '../auth/service.ts';
import {permits} from '../access/policy.ts';
import {sha256} from '../auth/crypto.ts';
import {auditInsert} from '../access/audit.ts';
import {parseCard,validateCard} from './card-payload.ts';
import {scoreRound,type ScoreBreakdown} from './scoring.ts';
import type {RoundKind,DrawCleanupPiece} from './cleanup.ts';
import type {RobotCategory} from './animals.ts';
export type MatchStatus='PENDING'|'CONFLICT'|'MATCHED'|'REVIEW_REQUIRED';
type Role='SINGLE'|'A'|'B';
type Attempt={id:string;season_id:string;category_id:string;round_id:string;draw_id:string;rule_version_id:string;epoch_id:string;state:string;judges_mode:'SINGLE'|'DUAL';kind:RoundKind;code:RobotCategory;authority:'LOCAL'|'CLOUD'};
type Head={assignment_id:string;role:Role;card_rev_id:string|null;shared_json:string|null;shared_hash:string|null;team_json:string|null;digest:string|null};
export interface MatchResult{attemptId:string;mode:'SINGLE'|'DUAL';status:MatchStatus;inputDigest:string;sharedHash:string|null;references:{role:Role;revisionId:string}[];missing:Role[];differences:string[];breakdown:ScoreBreakdown[]|null;matchId:string|null;revision:number|null}
async function getAttempt(db:Database,id:string){
 const a=(await db.query<Attempt>(stmt(`SELECT a.id,a.season_id,a.category_id,a.round_id,a.draw_id,a.rule_version_id,a.epoch_id,a.state,a.judges_mode,r.kind,c.code,e.authority FROM round_attempt a JOIN round r ON r.id=a.round_id JOIN category c ON c.id=a.category_id AND c.season_id=a.season_id JOIN authority_epoch e ON e.id=a.epoch_id AND e.season_id=a.season_id WHERE a.id=? AND a.state<>'VOID' AND a.judges_mode IN('SINGLE','DUAL') AND e.state='ACTIVE'`,id)))[0];if(!a)throw Error('NOT_FOUND');return a;
}
export async function authorizeReconciliation(db:Database,p:Principal,taskId:string,attemptId:string,authority:'LOCAL'|'CLOUD',chiefOnly=false){
 const a=await getAttempt(db,attemptId);if(a.authority!==authority)throw Error('NOT_FOUND');
 const link=(await db.query(stmt('SELECT task_id FROM round_task_link WHERE task_id=? AND round_id=? AND season_id=? AND category_id=?',taskId,a.round_id,a.season_id,a.category_id)))[0];if(!link)throw Error('NOT_FOUND');
 const scope={seasonId:a.season_id,categoryId:a.category_id,taskId};
 const chief=await permits(db,p,'robotics.approve',scope);
 if(!chief&&(chiefOnly||!await permits(db,p,'robotics.submit',scope)||!(await db.query(stmt("SELECT id FROM round_judge_assignment WHERE attempt_id=? AND task_id=? AND user_id=? AND state='ACTIVE'",attemptId,taskId,p.userId))).length))throw Error('NOT_FOUND');
 return {a,chief};
}
export async function latestSubmittedHeads(db:Database,attemptId:string):Promise<Head[]>{
 return db.query<Head>(stmt(`SELECT j.id assignment_id,j.role,v.id card_rev_id,v.shared_json,v.shared_hash,v.team_json,v.digest
 FROM round_judge_assignment j LEFT JOIN judge_card c ON c.assignment_id=j.id LEFT JOIN judge_card_rev v ON v.card_id=c.id AND v.state='SUBMITTED'
 AND v.num=(SELECT MAX(x.num) FROM judge_card_rev x WHERE x.card_id=c.id AND x.state='SUBMITTED')
 WHERE j.attempt_id=? AND j.state='ACTIVE' ORDER BY j.role`,attemptId));
}
function diff(a:unknown,b:unknown,path='',out:string[]=[]):string[]{
 if(JSON.stringify(a)===JSON.stringify(b)||out.length>=64)return out;
 if(a!==null&&b!==null&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b)){
  const aa=a as Record<string,unknown>,bb=b as Record<string,unknown>;for(const k of [...new Set([...Object.keys(aa),...Object.keys(bb)])].sort()){diff(aa[k],bb[k],path?path+'.'+k:k,out);if(out.length>=64)break}
 }else out.push(path||'shared');
 return out;
}
export async function deriveMatch(db:Database,a:Attempt){
 const heads=await latestSubmittedHeads(db,a.id),expected:Role[]=a.judges_mode==='SINGLE'?['SINGLE']:['A','B'];
 const missing=expected.filter(role=>!heads.some(h=>h.role===role&&h.card_rev_id));
 const references=heads.filter(h=>h.card_rev_id!==null).map(h=>({role:h.role,revisionId:h.card_rev_id!}));
 const inputDigest=await sha256(JSON.stringify([a.id,a.draw_id,a.rule_version_id,a.epoch_id,a.judges_mode,heads.map(h=>[h.assignment_id,h.role,h.card_rev_id,h.digest])]));
 let status:MatchStatus='PENDING',differences:string[]=[],breakdown:ScoreBreakdown[]|null=null,sharedHash:string|null=null;
 if(missing.length===0&&heads.length===expected.length){
  const payloads=heads.map(h=>parseCard({shared:JSON.parse(h.shared_json!),teams:JSON.parse(h.team_json!)}));
  if(heads.length===2&&heads[0]!.shared_hash!==heads[1]!.shared_hash){status='CONFLICT';differences=diff(payloads[0]!.shared,payloads[1]!.shared);}
  else{
   sharedHash=heads[0]!.shared_hash;
   const draw=await db.query<{pieceCode:string;kind:'FIRE'|'WASTE'}>(stmt("SELECT piece_code pieceCode,kind FROM draw_piece WHERE draw_id=? AND kind<>'BROWN' ORDER BY piece_code",a.draw_id)) as DrawCleanupPiece[];
   for(const [i,p] of payloads.entries())validateCard(p,a.code,a.kind,draw,expected.length===1?(a.kind==='SKILLS'||a.kind==='TIE_BREAK'?['SOLO']:['A','B']):[heads[i]!.role as 'A'|'B']);
   const computed=scoreRound(a.code,a.kind,draw,payloads[0]!.shared,payloads.flatMap(p=>p.teams));
   status=computed.status==='CALCULATED'?'MATCHED':'REVIEW_REQUIRED';differences=computed.reviewReasons;breakdown=computed.breakdown;
  }
 }
 const existing=(await db.query<{id:string;rev:number}>(stmt('SELECT id,rev FROM shared_match_rev WHERE attempt_id=? AND input_digest=?',a.id,inputDigest)))[0];
 const result:MatchResult={attemptId:a.id,mode:a.judges_mode,status,inputDigest,sharedHash,references,missing,differences,breakdown,matchId:existing?.id??null,revision:existing?.rev??null};
 // Missing peer inputs never returned. Conflicting facts are described by path only.
 return {result,heads};
}
export async function readReconciliation(db:Database,p:Principal,taskId:string,attemptId:string,authority:'LOCAL'|'CLOUD'){
 const {a}=await authorizeReconciliation(db,p,taskId,attemptId,authority);return (await deriveMatch(db,a)).result;
}
export async function refreshReconciliation(db:Database,p:Principal,taskId:string,attemptId:string,authority:'LOCAL'|'CLOUD',now=new Date()){
 const {a,chief}=await authorizeReconciliation(db,p,taskId,attemptId,authority);
 const {result,heads}=await deriveMatch(db,a);if(result.matchId)return result;
 const prev=(await db.query<{n:number}>(stmt('SELECT COALESCE(MAX(rev),0) n FROM shared_match_rev WHERE attempt_id=?',a.id)))[0]?.n??0;
 const id=crypto.randomUUID(),g=crypto.randomUUID(),at=now.toISOString(),rev=prev+1;
 const commands=[stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(
 SELECT 1 FROM round_attempt a JOIN round_task_link l ON l.round_id=a.round_id AND l.season_id=a.season_id AND l.category_id=a.category_id
 JOIN scoped_task t ON t.id=l.task_id AND t.state='ACTIVE' JOIN role_assignment r ON r.task_id=t.id AND r.user_id=? AND r.season_id=a.season_id AND r.category_id=a.category_id
 JOIN session s ON s.user_id=r.user_id AND s.id=? JOIN user_account u ON u.id=r.user_id JOIN authority_epoch e ON e.id=a.epoch_id AND e.season_id=a.season_id
 WHERE a.id=? AND a.state<>'VOID' AND e.state='ACTIVE' AND e.authority=? AND t.id=? AND r.role_code=? AND r.state='ACTIVE' AND (r.valid_until IS NULL OR r.valid_until>?)
 AND s.revoked_at IS NULL AND s.expires_at>? AND u.state='ACTIVE' AND COALESCE((SELECT MAX(rev) FROM shared_match_rev WHERE attempt_id=a.id),0)=?
 AND (SELECT COUNT(*) FROM round_judge_assignment j WHERE j.attempt_id=a.id AND j.state='ACTIVE')=?
 ) THEN 1 ELSE 0 END`,g,p.userId,p.sessionId,a.id,authority,taskId,chief?'COMPETITION_CHIEF':'ROBOTICS_JUDGE',at,at,prev,heads.length)];
 for(const h of heads){const hg=crypto.randomUUID();commands.push(stmt(`INSERT INTO write_guard(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM round_judge_assignment j WHERE j.id=? AND j.attempt_id=? AND j.state='ACTIVE' AND
 COALESCE((SELECT v.id FROM judge_card c JOIN judge_card_rev v ON v.card_id=c.id WHERE c.assignment_id=j.id AND v.state='SUBMITTED' ORDER BY v.num DESC LIMIT 1),'')=?) THEN 1 ELSE 0 END`,hg,h.assignment_id,a.id,h.card_rev_id??''),stmt('DELETE FROM write_guard WHERE id=?',hg));}
 commands.push(stmt('INSERT INTO shared_match_rev(id,attempt_id,rev,mode,status,input_digest,canonical_shared_hash,conflicts_json,breakdown_json,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,a.id,rev,a.judges_mode,result.status,result.inputDigest,result.sharedHash,JSON.stringify(result.differences),result.breakdown?JSON.stringify(result.breakdown):null,p.userId,at),
 ...result.references.map(r=>stmt('INSERT INTO match_card_ref(match_id,card_rev_id,role) VALUES(?,?,?)',id,r.revisionId,r.role)),await auditInsert({seasonId:a.season_id,epochId:a.epoch_id,actorId:p.userId,action:'SHARED_RECONCILIATION',targetKind:'ROUND_ATTEMPT',targetId:a.id,priorRevision:prev,newRevision:rev,reasonCode:result.status,at}),stmt('DELETE FROM write_guard WHERE id=?',g));
 try{await db.batch(commands)}catch{return (await deriveMatch(db,await getAttempt(db,a.id))).result}
 return {...result,matchId:id,revision:rev};
}
