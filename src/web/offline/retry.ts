import {deviceVault,type OfflineRecord,type OfflineVault} from './vault.ts';
type Fetcher=typeof fetch;
const recordObj=(x:unknown)=>x&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:null;
function commandFor(record:OfflineRecord){
 const cmd=recordObj(record.command);if(!cmd||cmd.epochId!==record.epochId||typeof cmd.commandUuid!=='string'||!/^[-a-f0-9]{36}$/i.test(cmd.commandUuid)||!Number.isSafeInteger(cmd.expectedRevision)||Number(cmd.expectedRevision)<0||typeof cmd.ruleVersionId!=='string')throw Error('OFFLINE_COMMAND_SCOPE');
 if(record.kind==='ROBOTICS'&&(cmd.taskId!==record.taskId||typeof cmd.attemptId!=='string'||typeof cmd.drawId!=='string'||!['DRAFT','SUBMITTED'].includes(String(cmd.state))))throw Error('OFFLINE_COMMAND_SCOPE');
 return cmd;
}
/** Retry EXACTLY the recorded command, even if server already advanced after lost ACK. Server remains authority. */
export async function retryOfflineRecord(record:OfflineRecord,vault:OfflineVault=deviceVault,fetcher:Fetcher=fetch){
 if(!vault.unlocked||vault.ownerId!==record.ownerId||record.state!=='PENDING_ACK')throw Error('OFFLINE_RETRY_SCOPE');
 const stored=await vault.get(record.kind,record.taskId);if(!stored||stored.state!=='PENDING_ACK'||JSON.stringify(stored.command)!==JSON.stringify(record.command))throw Error('OFFLINE_COMMAND_CHANGED');
 const cmd=commandFor(stored),request={credentials:'same-origin' as const,cache:'no-store' as const};
 let auth:Response;try{auth=await fetcher('/api/v1/auth/me',request)}catch{return {state:'PENDING_ACK' as const,reason:'OFFLINE'}}
 if(!auth.ok)return {state:'PENDING_ACK' as const,reason:'AUTH_REQUIRED'};
 const account=recordObj(await auth.json());if(account?.userId!==stored.ownerId)return {state:'PENDING_ACK' as const,reason:'ACCOUNT_MISMATCH'};
 const task=encodeURIComponent(stored.taskId),url=stored.kind==='ROBOTICS'?'/api/v1/robotics/tasks/'+task+'/card/revisions':'/api/v1/evaluation/tasks/'+task+'/submit';
 let response:Response;try{response=await fetcher(url,{...request,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(cmd)})}catch{return {state:'PENDING_ACK' as const,reason:'OFFLINE'}}
 if(!response.ok){
  if(response.status===401||response.status===429||response.status>=500)return {state:'PENDING_ACK' as const,reason:'RETRY_LATER'};
  const conflictCode='HTTP_'+response.status;await vault.put({...stored,state:'CONFLICT',conflictCode,updatedAt:new Date().toISOString()});return {state:'CONFLICT' as const,reason:conflictCode};
 }
 const ack=recordObj(await response.json()),receiptId=stored.kind==='ROBOTICS'?ack?.revisionId:ack?.id;
 if(!ack||typeof receiptId!=='string'||ack.revision!==Number(cmd.expectedRevision)+1||typeof ack.replayed!=='boolean'||stored.kind==='ROBOTICS'&&ack.state!==cmd.state)return {state:'PENDING_ACK' as const,reason:'ACK_INVALID'};
 const newContext={...recordObj(stored.context),revision:ack.revision,...(stored.kind==='ROBOTICS'?{state:ack.state}:{})};
 await vault.put({...stored,context:newContext,state:'ACKED',ack:{receiptId,revision:ack.revision as number,replayed:ack.replayed},updatedAt:new Date().toISOString()});
 return {state:'ACKED' as const,reason:ack.replayed?'REPLAY_ACK':'SERVER_ACK'};
}
export async function retryAll(vault:OfflineVault=deviceVault,fetcher:Fetcher=fetch){const results=[];for(const r of await vault.list())if(r.state==='PENDING_ACK')results.push({taskId:r.taskId,...await retryOfflineRecord(r,vault,fetcher)});return results}
