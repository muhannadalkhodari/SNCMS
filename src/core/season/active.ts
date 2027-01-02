import {stmt,type Database} from '../db/port.ts';
export type ActiveSeason={id:string;slug:string;title:string;timezone:string;epoch_id:string|null;authority:string|null};
/** No fallback to DRAFT and no client-chosen season. Missing/multiple seasons fail closed. */
export async function activeSeason(db:Database){
 const rows=await db.query<ActiveSeason>(stmt("SELECT s.id,s.slug,s.title,s.timezone,e.id epoch_id,e.authority FROM season s LEFT JOIN authority_epoch e ON e.season_id=s.id AND e.state='ACTIVE' WHERE s.status='ACTIVE' LIMIT 2"));
 if(rows.length!==1)throw Error('ACTIVE_SEASON_REQUIRED');
 return rows[0]!;
}
