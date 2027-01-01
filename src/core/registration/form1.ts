import { sha256 } from '../auth/crypto.ts';
import { stmt, type Database, type Statement } from '../db/port.ts';
import { encryptPayload, keyedDigest, type ImportKeys } from './crypto.ts';
/** Digest verified from the active A–K header row; columns L+ are not mapped. No sheet ID or URL is stored in source. */
export const FORM1_ACTIVE_HEADER_DIGEST='e02ae44b09bc8f2acaa6c246b6bd941c4544c60fcbe57b8851c54979494669be';
export interface SnapshotRow {values:readonly string[];responseId?:string}
export interface Snapshot {headers:readonly string[];rows:readonly SnapshotRow[]}
export interface Form1Config {seasonId:string;sourceAlias:string;headerDigest:string;categoryLabels:Readonly<Record<string,'SCHOOL'|'UNI'>>}
type Category={id:string;code:string;min_roster:number;max_roster:number};
type Reason='MISSING_ACTIVE_FIELD'|'UNKNOWN_CATEGORY'|'INVALID_EXPECTED_SIZE'|'INVALID_PHONE'|'LEGACY_VALUES'|'DUPLICATE_INPUT'|'EDITED_RESPONSE'|'AMBIGUOUS_TEAM';
type Parsed={identity:string;fingerprint:string;matchKey:string;category:Category|null;name:string;size:number|null;reasons:Reason[];encrypted:string};
const normalized=(v:string)=>v.normalize('NFKC').trim().replace(/\s+/gu,' ');
function phone(v:string){const cleaned=v.replace(/[\s()-]/g,'').replace(/^\+963/,'0').replace(/^00963/,'0');return /^09\d{8}$/.test(cleaned)?cleaned:null}
async function parse(db:Database,snapshot:Snapshot,config:Form1Config,keys:ImportKeys){
  if(snapshot.headers.length<11||await sha256(JSON.stringify(snapshot.headers.slice(0,11)))!==config.headerDigest)throw new Error('FORM1_HEADER_MISMATCH');
  if(snapshot.rows.length>5000)throw new Error('IMPORT_ROW_LIMIT');
  const sourceKey=await keyedDigest(keys,'source',config.sourceAlias);
  const categories=await db.query<Category>(stmt('SELECT id,code,min_roster,max_roster FROM category WHERE season_id=?',config.seasonId));
  if(!categories.length)throw Error('SEASON_NOT_CONFIGURED');
  const parsed:Parsed[]=[];
  for(const row of snapshot.rows){
    if(row.values.every(v=>!v.trim()))continue;
    if(row.values.some(v=>v.length>8192))throw Error('FORM1_CELL_TOO_LARGE');
    const active=Array.from({length:11},(_,i)=>normalized(row.values[i]??''));
    const [submitted,name,label,org,sizeRaw,contact,whatsapp,role,eligible,original,email]=active as [string,string,string,string,string,string,string,string,string,string,string];
    const reasons:Reason[]=[];
    if(active.some(v=>!v))reasons.push('MISSING_ACTIVE_FIELD');
    const code=Object.hasOwn(config.categoryLabels,label)?config.categoryLabels[label]:undefined;
    const category=categories.find(c=>c.code===code)??null;
    if(!category)reasons.push('UNKNOWN_CATEGORY');
    const size=/^[0-9]+$/.test(sizeRaw)?Number(sizeRaw):null;
    if(size===null||!Number.isSafeInteger(size)||!category||size<category.min_roster||size>category.max_roster)reasons.push('INVALID_EXPECTED_SIZE');
    const contactPhone=phone(whatsapp);if(!contactPhone)reasons.push('INVALID_PHONE');
    if(row.values.slice(11).some(v=>v.trim()))reasons.push('LEGACY_VALUES');
    // Preserve original active contact/time only in keyed/encrypted storage, never in preview/log.
    const payload={submitted,name,label,org,size,contact,whatsapp:contactPhone??whatsapp,role,eligible,original,email};
    const fingerprint=await keyedDigest(keys,'form1-payload',[sourceKey,payload]);
    const identity=await keyedDigest(keys,row.responseId?'form1-response-id':'form1-fallback',[sourceKey,row.responseId??fingerprint]);
    const matchKey=await keyedDigest(keys,'team-name',[config.seasonId,category?.id??label,name.toLowerCase()]);
    parsed.push({identity,fingerprint,matchKey,category,name,size,reasons,encrypted:await encryptPayload(keys,[config.seasonId,sourceKey,identity,fingerprint].join(':'),payload)});
  }
  return {sourceKey,parsed};
}
export interface ImportSummary {read:number;candidates:number;repeated:number;review:number;reasons:Record<string,number>}
async function evaluate(db:Database,config:Form1Config,sourceKey:string,parsed:Parsed[]){
  const existing=await db.query<{identity_key:string;fingerprint:string}>(stmt("SELECT identity_key,fingerprint FROM registration_response WHERE season_id=? AND source_key=? AND source_kind='FORM1'",config.seasonId,sourceKey));
  const teams=await db.query<{match_key:string}>(stmt('SELECT match_key FROM team WHERE season_id=?',config.seasonId));
  const identities=new Map(existing.map(r=>[r.identity_key,r.fingerprint]));
  const occupied=new Set(teams.map(t=>t.match_key));
  const counts=new Map<string,number>();for(const r of parsed)counts.set(r.identity,(counts.get(r.identity)??0)+1);
  const summary:ImportSummary={read:parsed.length,candidates:0,repeated:0,review:0,reasons:{}};
  const out:{r:Parsed;kind:'candidate'|'repeated'|'review';reasons:Reason[]}[]=[];
  for(const r of parsed){
    const reasons=[...r.reasons];const old=identities.get(r.identity),duplicate=(counts.get(r.identity)??0)>1;
    if(duplicate)reasons.push('DUPLICATE_INPUT');
    if(old&&old!==r.fingerprint)reasons.push('EDITED_RESPONSE');
    if(old===r.fingerprint&&!duplicate){summary.repeated++;out.push({r,kind:'repeated',reasons:[]});continue}
    if(occupied.has(r.matchKey)&&!old)reasons.push('AMBIGUOUS_TEAM');
    if(reasons.length){summary.review++;for(const reason of new Set(reasons))summary.reasons[reason]=(summary.reasons[reason]??0)+1;out.push({r,kind:'review',reasons:[...new Set(reasons)]});}
    else{summary.candidates++;occupied.add(r.matchKey);out.push({r,kind:'candidate',reasons:[]});}
    identities.set(r.identity,r.fingerprint);
  }
  return {summary,out};
}
/** Read-only mapping/preview. Output contains aggregate counts and reason codes only. */
export async function previewForm1(db:Database,snapshot:Snapshot,config:Form1Config,keys:ImportKeys){
  const {sourceKey,parsed}=await parse(db,snapshot,config,keys);
  return (await evaluate(db,config,sourceKey,parsed)).summary;
}
/** Exclusive trusted staging import from a copied snapshot; no Google API writes or approval.
 * Real imports remain disabled until authorized role/epoch and security acceptance are wired. */
export async function stageForm1(db:Database,snapshot:Snapshot,config:Form1Config,keys:ImportKeys,now=new Date().toISOString()){
  const {sourceKey,parsed}=await parse(db,snapshot,config,keys);
  const {summary,out}=await evaluate(db,config,sourceKey,parsed);
  const runId=crypto.randomUUID(),commands:Statement[]=[stmt('INSERT INTO import_run(id,season_id,source_key,source_kind,schema_digest,status,row_count,created_at) VALUES(?,?,?,?,?,?,?,?)',runId,config.seasonId,sourceKey,'FORM1',config.headerDigest,summary.review?'REVIEW':'COMMITTED',summary.read,now)];
  const staged=new Set<string>();
  for(const {r,kind,reasons} of out){
    if(kind==='repeated')continue;
    const responseId=crypto.randomUUID();
    if(kind==='candidate'&&r.category&&r.size){
      const teamId=crypto.randomUUID();
      commands.push(stmt('INSERT INTO team(id,season_id,category_id,team_code,initial_name,match_key,expected_size,registration_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)',teamId,config.seasonId,r.category.id,'T-'+teamId, r.name,r.matchKey,r.size,'CANDIDATE',now));
      commands.push(stmt('INSERT INTO registration_response(id,season_id,run_id,source_key,source_kind,identity_key,fingerprint,category_code,team_id,encrypted_payload,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',responseId,config.seasonId,runId,sourceKey,'FORM1',r.identity,r.fingerprint,r.category.code,teamId,r.encrypted,'CANDIDATE',now));
    }else{
      for(const reason of reasons){
        commands.push(stmt('INSERT INTO import_conflict(id,run_id,identity_key,reason_code,proposal_fingerprint,encrypted_proposal,state,created_at) VALUES(?,?,?,?,?,?,?,?)',crypto.randomUUID(),runId,r.identity,reason,r.fingerprint,r.encrypted,'REVIEW',now));
      }
      if(!staged.has(r.identity)){
        commands.push(stmt('INSERT INTO registration_response(id,season_id,run_id,source_key,source_kind,identity_key,fingerprint,category_code,team_id,encrypted_payload,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(season_id,source_key,source_kind,identity_key) DO NOTHING',responseId,config.seasonId,runId,sourceKey,'FORM1',r.identity,r.fingerprint,r.category?.code??null,null,r.encrypted,'REVIEW',now));
      }
    }
    staged.add(r.identity);
  }
  // Until checkpointed chunking is implemented in the import workflow, fail closed rather than exceed D1 statement limits or partially import.
  if(commands.length>40)throw Error('IMPORT_BATCH_REQUIRES_CHECKPOINTED_PARTITION');
  await db.batch(commands);
  return {runId,...summary};
}
