import { stmt, type Statement } from '../db/port.ts';
import { sha256 } from '../auth/crypto.ts';
export type AuditInput={seasonId:string;epochId:string;actorId:string;action:string;targetKind:string;targetId:string;priorRevision:number|null;newRevision:number|null;reasonCode:string;at:string};
/** No free-form bodies, PII, tokens, or source documents. Return insert to compose with the authorized mutation in one atomic batch. */
export async function auditInsert(input:AuditInput):Promise<Statement>{
  for(const value of [input.action,input.targetKind,input.reasonCode])if(!/^[A-Z][A-Z0-9_]{1,63}$/.test(value))throw Error('INVALID_AUDIT_CODE');
  for(const value of [input.seasonId,input.epochId,input.actorId,input.targetId])if(!/^[a-zA-Z0-9_-]{1,80}$/.test(value))throw Error('INVALID_AUDIT_ID');
  const id=crypto.randomUUID();
  const values=[id,input.seasonId,input.epochId,input.actorId,input.action,input.targetKind,input.targetId,input.priorRevision,input.newRevision,input.reasonCode,input.at] as const;
  return stmt('INSERT INTO audit_event(id,season_id,epoch_id,actor_id,action,target_kind,target_id,prior_revision,new_revision,reason_code,at,integrity_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',...values,await sha256(JSON.stringify(values)));
}
