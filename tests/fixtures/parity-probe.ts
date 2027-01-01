import { migrate } from '../../src/core/db/migrations.ts';
import { stmt, type Database } from '../../src/core/db/port.ts';
export interface Summary {animalNet:number;balance:number;fast:number;wasteAtRelease:number}
export interface Individual {clean:number;return:number;prevention:number;penalties:number}
/** Reference-fixture arithmetic only, not a production rules engine or fact validator. */
export const referenceScore = (s:Summary,i:Individual) => Math.max(0,s.animalNet+s.balance+s.fast-3*s.wasteAtRelease+2*i.clean+i.return+i.prevention-i.penalties);
export async function parityProbe(db:Database, fixtures:{scoreFixtures:{shared:Summary;A:Individual;B:Individual;expected:number[]}[]}) {
  const at='2027-01-01T00:00:00.000Z';
  const current=await migrate(db,at);
  await db.batch([
    stmt('INSERT INTO season(id,slug,title,status,timezone,created_at) VALUES(?,?,?,?,?,?)','s','synthetic','Synthetic','DRAFT','UTC',at),
    stmt('INSERT INTO category(id,season_id,code,label,min_roster,max_roster,max_round_score,age_rule,grade_rule,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','c','s','SCHOOL','Synthetic',3,6,200,'test','test',at),
    stmt('INSERT INTO rule_version(id,season_id,version,source_digest,config_json,approval_status,approved_by,approved_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)','r','s','fixture','synthetic',JSON.stringify({synthetic:true}),'APPROVED','synthetic-reviewer',at,at),
    stmt('INSERT INTO season_current_rule(season_id,rule_version_id) VALUES(?,?)','s','r'),
  ]);
  const cat=await db.query(stmt('SELECT code,min_roster,max_roster,max_round_score FROM category WHERE season_id=? ORDER BY code','s'));
  const rules=await db.query(stmt('SELECT r.version,r.approval_status,r.config_json FROM season_current_rule s JOIN rule_version r ON r.season_id=s.season_id AND r.id=s.rule_version_id'));
  const scores=fixtures.scoreFixtures.map(f=>[referenceScore(f.shared,f.A),referenceScore(f.shared,f.B)]);
  return {schema:current,category:cat,rules,scores};
}
