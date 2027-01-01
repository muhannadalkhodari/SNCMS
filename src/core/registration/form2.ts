import {sha256} from '../auth/crypto.ts';
import {stmt,type Database,type Statement} from '../db/port.ts';
import {commitImportPlan,type ImportActor} from './checkpoint.ts';
import {decryptPayload,encryptPayload,keyedDigest,type ImportKeys} from './crypto.ts';
import type {Snapshot,ImportSummary,Form1Config} from './form1.ts';
export const FORM2_ACTIVE_HEADER_DIGEST='8598e8c597fa298c7c73b920442dcaa73074c55338276a0c6344cb3099ef4351';
type Category = {id:string;code:string;min_roster:number;max_roster:number}
export interface Form2Config extends Form1Config {supervisorYes:readonly string[];supervisorNo:readonly string[]}
export interface RosterMemberInput {name:string;birthDateRaw:string;institution:string;gradeRaw:string}
export interface RosterPayload {submitted:string;initialName:string;finalName:string|null;categoryLabel:string;contactPhone:string;declaredCount:number|null;members:RosterMemberInput[];supervisor:{name:string;phone:string;role:string|null;ageConfirmation:string|null}|null;email:string;consentRef:string}
type Reason='MISSING_SHARED'|'UNKNOWN_CATEGORY'|'INVALID_COUNT'|'MISSING_MEMBER'|'INACTIVE_BRANCH_VALUES'|'SUPERVISOR_REVIEW'|'INVALID_PHONE'|'NO_UNIQUE_NAME_PHONE_MATCH'|'ROSTER_ALREADY_SUBMITTED'|'EDITED_RESPONSE'|'DUPLICATE_INPUT';
type Parsed={identity:string;fingerprint:string;encrypted:string;teamId:string|null;category:Category|null;count:number|null;reasons:Reason[]};
const normalize=(v:string)=>v.normalize('NFKC').trim().replace(/\s+/gu,' ');
const phone=(v:string)=>{const p=v.replace(/[\s()-]/g,'').replace(/^\+963/,'0').replace(/^00963/,'0');return /^09\d{8}$/.test(p)?p:null};
async function parse(db:Database,snapshot:Snapshot,config:Form2Config,keys:ImportKeys){
  if(snapshot.headers.length<64||await sha256(JSON.stringify(snapshot.headers.slice(0,64)))!==config.headerDigest)throw Error('FORM2_HEADER_MISMATCH');
  if(snapshot.rows.length>5000)throw Error('IMPORT_ROW_LIMIT');
  const sourceKey=await keyedDigest(keys,'source',config.sourceAlias);
  const categories=await db.query<Category>(stmt('SELECT id,code,min_roster,max_roster FROM category WHERE season_id=?',config.seasonId));
  if(!categories.length)throw Error('SEASON_NOT_CONFIGURED');
  const parsed:Parsed[]=[];
  for(const row of snapshot.rows){
    if(row.values.every(v=>!v.trim()))continue;
    if(row.values.some(v=>v.length>8192))throw Error('FORM2_CELL_TOO_LARGE');
    const a=Array.from({length:64},(_,i)=>normalize(row.values[i]??''));
    const get=(i:number)=>a[i]??'';
    const reasons:Reason[]=[];
    const submitted=get(0),initialName=get(1),finalName=get(2)||null,categoryLabel=get(3),contactPhone=phone(get(4)),email=get(62),consentRef=get(63);
    if(!submitted||!initialName||!categoryLabel||!get(4)||!email||!consentRef)reasons.push('MISSING_SHARED');
    if(!contactPhone)reasons.push('INVALID_PHONE');
    const code=Object.hasOwn(config.categoryLabels,categoryLabel)?config.categoryLabels[categoryLabel]:undefined;
    const category=categories.find(c=>c.code===code)??null;
    if(!category)reasons.push('UNKNOWN_CATEGORY');
    const school=code==='SCHOOL',uni=code==='UNI';
    const countRaw=school?get(5):uni?get(37):'';
    const count=/^[0-9]+$/.test(countRaw)?Number(countRaw):null;
    const activeCount=count&&Number.isSafeInteger(count)&&count>=1&&count<=6?count:0;
    if(!category||count===null||!Number.isSafeInteger(count)||count<category.min_roster||count>category.max_roster||count>6)reasons.push('INVALID_COUNT');
    const members:RosterMemberInput[]=[];
    const start=school?10:38,end=school?34:62;
    if(school||uni){
      for(let i=0;i<activeCount;i++){
        const j=start+4*i,m={name:get(j),birthDateRaw:get(j+1),institution:get(j+2),gradeRaw:get(j+3)};
        if(Object.values(m).some(v=>!v))reasons.push('MISSING_MEMBER');members.push(m);
      }
      if(a.slice(start+activeCount*4,end).some(Boolean)|| (school?a.slice(34,62):a.slice(5,34)).some(Boolean)||row.values.slice(64).some(v=>v.trim()))reasons.push('INACTIVE_BRANCH_VALUES');
    }
    let supervisor:RosterPayload['supervisor']=null;
    if(school){
      supervisor={name:get(6),phone:phone(get(7))??get(7),role:get(8)||null,ageConfirmation:get(9)||null};
      if(!supervisor.name||!phone(get(7))||!supervisor.role||!supervisor.ageConfirmation)reasons.push('SUPERVISOR_REVIEW');
    }else if(uni){
      if(config.supervisorYes.includes(get(34))){
        supervisor={name:get(35),phone:phone(get(36))??get(36),role:null,ageConfirmation:null};
        if(!supervisor.name||!phone(get(36)))reasons.push('SUPERVISOR_REVIEW');
      }else if(!config.supervisorNo.includes(get(34)))reasons.push('SUPERVISOR_REVIEW');
      else if(get(35)||get(36))reasons.push('INACTIVE_BRANCH_VALUES');
    }
    const payload:RosterPayload={submitted,initialName,finalName,categoryLabel,contactPhone:contactPhone??get(4),declaredCount:count,members,supervisor,email,consentRef};
    const fingerprint=await keyedDigest(keys,'form2-payload',[sourceKey,payload]);
    const identity=await keyedDigest(keys,row.responseId?'form2-response-id':'form2-fallback',[sourceKey,row.responseId??fingerprint]);
    let teamId:string|null=null;
    if(category&&contactPhone&&initialName){
      const matchKey=await keyedDigest(keys,'team-name',[config.seasonId,category.id,initialName.toLowerCase()]);
      const possible=await db.query<{id:string;source_key:string;identity_key:string;fingerprint:string;encrypted_payload:string}>(stmt(`SELECT t.id,r.source_key,r.identity_key,r.fingerprint,r.encrypted_payload FROM team t JOIN registration_response r ON r.team_id=t.id AND r.season_id=t.season_id AND r.source_kind='FORM1'
        WHERE t.season_id=? AND t.category_id=? AND t.match_key=? AND t.registration_status NOT IN('REJECTED','WITHDRAWN')`,config.seasonId,category.id,matchKey));
      const matches=new Set<string>();
      for(const p of possible){
        const decoded=await decryptPayload(keys,[config.seasonId,p.source_key,p.identity_key,p.fingerprint].join(':'),p.encrypted_payload) as {whatsapp?:unknown};
        if(decoded.whatsapp===contactPhone)matches.add(p.id);
      }
      // Name alone is never sufficient. Multiple candidate names/phones remain review.
      if(matches.size===1&&new Set(possible.map(p=>p.id)).size===1)teamId=[...matches][0]!;
    }
    if(!teamId)reasons.push('NO_UNIQUE_NAME_PHONE_MATCH');
    parsed.push({identity,fingerprint,encrypted:await encryptPayload(keys,[config.seasonId,sourceKey,identity,fingerprint].join(':'),payload),teamId,category,count,reasons:[...new Set(reasons)]});
  }
  return {sourceKey,parsed};
}
async function evaluate(db:Database,config:Form2Config,sourceKey:string,parsed:Parsed[]){
  const previous=await db.query<{identity_key:string;fingerprint:string}>(stmt("SELECT identity_key,fingerprint FROM registration_response WHERE season_id=? AND source_key=? AND source_kind='FORM2'",config.seasonId,sourceKey));
  const current=await db.query<{team_id:string}>(stmt("SELECT team_id FROM roster_submission WHERE season_id=? AND state IN('SUBMITTED','REVIEW','ACCEPTED')",config.seasonId));
  const occupied=new Set(current.map(r=>r.team_id)),old=new Map(previous.map(r=>[r.identity_key,r.fingerprint]));
  const duplicates=new Map<string,number>();for(const r of parsed)duplicates.set(r.identity,(duplicates.get(r.identity)??0)+1);
  const result:{r:Parsed;kind:'candidate'|'repeated'|'review';reasons:Reason[]}[]=[];
  const summary:ImportSummary={read:parsed.length,candidates:0,repeated:0,review:0,reasons:{}};
  for(const r of parsed){
    const reasons=[...r.reasons];const prior=old.get(r.identity),dupe=(duplicates.get(r.identity)??0)>1;
    if(prior===r.fingerprint&&!dupe){summary.repeated++;result.push({r,kind:'repeated',reasons:[]});continue;}
    if(dupe)reasons.push('DUPLICATE_INPUT');
    if(prior&&prior!==r.fingerprint)reasons.push('EDITED_RESPONSE');
    if(r.teamId&&occupied.has(r.teamId))reasons.push('ROSTER_ALREADY_SUBMITTED');
    if(reasons.length){summary.review++;for(const reason of new Set(reasons))summary.reasons[reason]=(summary.reasons[reason]??0)+1;result.push({r,kind:'review',reasons:[...new Set(reasons)]});}
    else{summary.candidates++;if(r.teamId)occupied.add(r.teamId);result.push({r,kind:'candidate',reasons:[]});}
    old.set(r.identity,r.fingerprint);
  }
  return {summary,result};
}
export async function previewForm2(db:Database,snapshot:Snapshot,config:Form2Config,keys:ImportKeys){
  const {sourceKey,parsed}=await parse(db,snapshot,config,keys);return (await evaluate(db,config,sourceKey,parsed)).summary;
}
/** Trusted copied snapshot staging only. No roster lock or name overwrite; no external writes. */
export async function stageForm2(db:Database,snapshot:Snapshot,config:Form2Config,keys:ImportKeys,now=new Date().toISOString(),actor?:ImportActor){
  const {sourceKey,parsed}=await parse(db,snapshot,config,keys);const {summary,result}=await evaluate(db,config,sourceKey,parsed);
  const runId=crypto.randomUUID(),groups:Statement[][]=[];
  for(const {r,kind,reasons} of result){
    if(kind==='repeated')continue;
    const commands:Statement[]=[];
    const id=crypto.randomUUID();
    if(kind==='candidate'&&r.teamId&&r.count&&r.category){
      commands.push(stmt('INSERT INTO registration_response(id,season_id,run_id,source_key,source_kind,identity_key,fingerprint,category_code,team_id,encrypted_payload,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',id,config.seasonId,runId,sourceKey,'FORM2',r.identity,r.fingerprint,r.category.code,r.teamId,r.encrypted,'CANDIDATE',now));
      commands.push(stmt('INSERT INTO roster_submission(id,season_id,team_id,response_id,declared_count,state,created_at) VALUES(?,?,?,?,?,?,?)',crypto.randomUUID(),config.seasonId,r.teamId,id,r.count,'SUBMITTED',now));
    }else{
      for(const reason of reasons)commands.push(stmt('INSERT INTO import_conflict(id,run_id,identity_key,reason_code,proposal_fingerprint,encrypted_proposal,state,created_at) VALUES(?,?,?,?,?,?,?,?)',crypto.randomUUID(),runId,r.identity,reason,r.fingerprint,r.encrypted,'REVIEW',now));
      commands.push(stmt('INSERT INTO registration_response(id,season_id,run_id,source_key,source_kind,identity_key,fingerprint,category_code,team_id,encrypted_payload,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(season_id,source_key,source_kind,identity_key) DO NOTHING',id,config.seasonId,runId,sourceKey,'FORM2',r.identity,r.fingerprint,r.category?.code??null,null,r.encrypted,'REVIEW',now));
    }
    groups.push(commands);
  }
  await commitImportPlan(db,{runId,seasonId:config.seasonId,sourceKey,sourceKind:'FORM2',schemaDigest:config.headerDigest,rowCount:summary.read,review:summary.review>0,createdAt:now,groups,...(actor?{actor}:{})});
  return {runId,...summary};
}
