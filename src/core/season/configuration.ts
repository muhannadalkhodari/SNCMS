import { stmt, type Database } from '../db/port.ts';
export interface CategoryDraft {code:'SCHOOL'|'UNI';label:string;minRoster:number;maxRoster:number;maxRoundScore:number;ageRule:string;gradeRule:string}
export interface CompetitionDraft {type:'ROBOTICS'|'RESEARCH'|'SOCIAL'|'ENGINEERING'|'SKILLS';weightBp:number;eligibilityFlag:boolean}
export interface RuleDraft {version:string;sourceDigest:string;config:Record<string,unknown>}
export interface SeasonDraft {slug:string;title:string;timezone:string;eventDay1?:string;eventDay2?:string;ageRefDate?:string;categories:CategoryDraft[];competitions:CompetitionDraft[];rule:RuleDraft}
const types=['ROBOTICS','RESEARCH','SOCIAL','ENGINEERING','SKILLS'];
function validDate(x:string|undefined){if(!x)return true;return /^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x}
function validateRule(rule:RuleDraft){
  if(!/^[A-Za-z0-9._-]{1,64}$/.test(rule.version)||!(/^[a-f0-9]{64}$/.test(rule.sourceDigest)))throw Error('INVALID_RULE_VERSION');
  if(!rule.config||typeof rule.config!=='object'||Array.isArray(rule.config))throw Error('INVALID_RULE_CONFIG');
  const json=JSON.stringify(rule.config);if(json.length>64_000)throw Error('RULE_CONFIG_TOO_LARGE');
  return json;
}
export function validateSeason(d:SeasonDraft){
  if(!/^[a-z0-9][a-z0-9-]{1,47}$/.test(d.slug)||!d.title.trim()||d.title.length>120)throw Error('INVALID_SEASON');
  try{new Intl.DateTimeFormat('en',{timeZone:d.timezone}).format()}catch{throw Error('INVALID_TIMEZONE')}
  if(![d.eventDay1,d.eventDay2,d.ageRefDate].every(validDate)||d.eventDay1&&d.eventDay2&&d.eventDay2<d.eventDay1)throw Error('INVALID_DATES');
  if(d.categories.length!==2||new Set(d.categories.map(c=>c.code)).size!==2||!d.categories.every(c=>['SCHOOL','UNI'].includes(c.code)&&c.label.trim()&&c.label.length<=80&&Number.isSafeInteger(c.minRoster)&&Number.isSafeInteger(c.maxRoster)&&c.minRoster>0&&c.maxRoster>=c.minRoster&&Number.isSafeInteger(c.maxRoundScore)&&c.maxRoundScore>0&&c.ageRule.trim()&&c.gradeRule.trim()))throw Error('INVALID_CATEGORIES');
  if(d.competitions.length!==5||new Set(d.competitions.map(c=>c.type)).size!==5||!d.competitions.every(c=>types.includes(c.type)&&Number.isInteger(c.weightBp)&&c.weightBp>=0&&c.weightBp<=10000&&typeof c.eligibilityFlag==='boolean')||d.competitions.reduce((n,c)=>n+c.weightBp,0)!==10000)throw Error('INVALID_COMPETITION_WEIGHTS');
  return validateRule(d.rule);
}
/** Exclusive trusted maintenance bootstrap only. No implicit approval, grant, live activation, or HTTP endpoint. */
export async function configureDraftSeason(db:Database,d:SeasonDraft,now=new Date().toISOString()){
  const json=validateSeason(d),id=crypto.randomUUID(),ruleId=crypto.randomUUID();
  const categories=d.categories.map(c=>({...c,id:crypto.randomUUID()}));
  const competitions=d.competitions.map(c=>({...c,id:crypto.randomUUID()}));
  await db.batch([
    stmt('INSERT INTO season(id,slug,title,status,timezone,event_day1,event_day2,age_ref_date,created_at) VALUES(?,?,?,?,?,?,?,?,?)',id,d.slug,d.title.trim(),'DRAFT',d.timezone,d.eventDay1??null,d.eventDay2??null,d.ageRefDate??null,now),
    ...categories.map(c=>stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',c.id,id,c.code,c.label,c.minRoster,c.maxRoster,c.maxRoundScore,c.ageRule,c.gradeRule,now)),
    ...competitions.map(c=>stmt('INSERT INTO competition(id,season_id,type,weight_bp,eligibility_flag,created_at) VALUES(?,?,?,?,?,?)',c.id,id,c.type,c.weightBp,c.eligibilityFlag?1:0,now)),
    stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,created_at) VALUES(?,?,?,?,?,?,?)',ruleId,id,d.rule.version,d.rule.sourceDigest,json,'DRAFT',now)
  ]);
  return {id,ruleId,categories:categories.map(c=>({id:c.id,code:c.code}))};
}
export async function addRuleDraft(db:Database,seasonId:string,d:RuleDraft,now=new Date().toISOString()){
  const json=validateRule(d),id=crypto.randomUUID();
  await db.batch([stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,created_at) VALUES(?,?,?,?,?,?,?)',id,seasonId,d.version,d.sourceDigest,json,'DRAFT',now)]);
  return id;
}
export async function readSeasonConfiguration(db:Database,seasonId:string){
  const season=(await db.query(stmt('SELECT id,slug,title,status,timezone,event_day1,event_day2,age_ref_date,revision FROM season WHERE id=?',seasonId)))[0];
  if(!season)return null;
  return {season,
    categories:await db.query(stmt('SELECT id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule FROM category WHERE season_id=? ORDER BY code',seasonId)),
    competitions:await db.query(stmt('SELECT type,weight_bp,eligibility_flag FROM competition WHERE season_id=? ORDER BY type',seasonId)),
    ruleVersions:await db.query(stmt('SELECT id,version,source_digest,approval_status FROM rule_version WHERE season_id=? ORDER BY version',seasonId)),
    currentRule:(await db.query(stmt('SELECT rule_version_id FROM season_current_rule WHERE season_id=?',seasonId)))[0]?.rule_version_id??null
  };
}
