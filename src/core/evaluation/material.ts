import {stmt,type Database} from '../db/port.ts';
import {chooseRevision,type Challenge,type RevisionEvidence} from './social-result.ts';
export const components={REPORT:'RESEARCH',PRESENTATION:'RESEARCH',DISCUSSION:'RESEARCH',C1:'SOCIAL',C2:'SOCIAL',C3:'SOCIAL',C4:'SOCIAL'} as const;
export type Component=keyof typeof components;
export function componentKind(component:Component){return component==='DISCUSSION'?null:component==='REPORT'?'RESEARCH_REPORT':component==='PRESENTATION'?'RESEARCH_SLIDES':'SOCIAL_'+component}
type Row={id:string;number:number;source_at:string|null;time_provenance:RevisionEvidence['timeProvenance'];accessibility:RevisionEvidence['accessibility']|null;deadline_status:RevisionEvidence['deadlineStatus']|null;verification_id:string|null;file_id:string|null;links_json:string};
export function safeLinks(json:string):string[]{const links=JSON.parse(json);return Array.isArray(links)?links.filter((l:unknown):l is string=>{if(typeof l!=='string')return false;try{const u=new URL(l);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port}catch{return false}}):[]}
export async function selectedMaterial(db:Database,season:string,team:string,rule:string,component:Component){
 const kind=componentKind(component);if(!kind)return {state:'DISCUSSION' as const,row:null,links:[] as string[]};
 const rows=await db.query<Row>(stmt(`SELECT r.id,r.number,r.source_at,r.time_provenance,v.id verification_id,v.accessibility,v.deadline_status,
 CASE WHEN p.file_id IS NOT NULL AND f.classification='PRIVATE' AND f.mime='application/pdf' THEN p.file_id ELSE NULL END file_id,r.links_json
 FROM submission s JOIN submission_rev r ON r.submission_id=s.id AND r.season_id=s.season_id
 LEFT JOIN submission_verification v ON v.submission_rev_id=r.id AND v.revision=(SELECT MAX(x.revision) FROM submission_verification x WHERE x.submission_rev_id=r.id)
 LEFT JOIN private_product_evidence p ON p.file_id=r.file_id AND p.team_id=s.team_id AND p.season_id=s.season_id AND p.purpose='DELIVERY'
 LEFT JOIN file_ref f ON f.id=p.file_id AND f.season_id=s.season_id
 WHERE s.team_id=? AND s.season_id=? AND s.kind=? AND r.rule_version_id=?`,team,season,kind,rule));
 const revisions=rows.map(r=>({id:r.id,sourceAt:r.source_at,number:r.number,timeProvenance:r.time_provenance,accessibility:r.accessibility??'REVIEW_REQUIRED',deadlineStatus:r.deadline_status??'REVIEW_REQUIRED'}));
 const selected=components[component]==='SOCIAL'?chooseRevision(component as Challenge,revisions):revisions.filter(r=>r.accessibility==='VALID'&&r.deadlineStatus==='ON_TIME'&&r.timeProvenance!=='UNVERIFIED'&&r.sourceAt!==null).sort((a,b)=>b.sourceAt!.localeCompare(a.sourceAt!)||b.number-a.number)[0]??null;
 const row=rows.find(r=>r.id===selected?.id)??null;
 if(!row)return {state:'REVIEW_REQUIRED' as const,row:null,links:[] as string[]};
 if(row.deadline_status==='RECOVERY_ZERO')return {state:'RECOVERY_ZERO' as const,row,links:[] as string[]};
 const links=safeLinks(row.links_json);
 if(components[component]==='RESEARCH'?!row.file_id:!row.file_id&&!links.length)return {state:'REVIEW_REQUIRED' as const,row,links:[] as string[]};
 return {state:'AVAILABLE' as const,row,links};
}
export async function boundMaterial(db:Database,s:{season_id:string;team_id:string;rule_version_id:string;component:string;submission_rev_id:string|null}){
 if(s.component==='DISCUSSION')return {state:'DISCUSSION',number:null,sourceAt:null,deadline:null,links:[] as string[],hasFile:false,fileId:null};
 if(!s.submission_rev_id)return {state:'UNBOUND',number:null,sourceAt:null,deadline:null,links:[] as string[],hasFile:false,fileId:null};
 const x=await selectedMaterial(db,s.season_id,s.team_id,s.rule_version_id,s.component as Component);
 if(x.state!=='AVAILABLE'||x.row?.id!==s.submission_rev_id)return {state:'REVIEW_REQUIRED',number:null,sourceAt:null,deadline:null,links:[] as string[],hasFile:false,fileId:null};
 return {state:'AVAILABLE',number:x.row.number,sourceAt:x.row.source_at,deadline:x.row.deadline_status,links:x.links,hasFile:!!x.row.file_id,fileId:x.row.file_id};
}
