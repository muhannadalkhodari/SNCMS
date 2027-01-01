export const BIOMES=['SEA','FOREST','DESERT','RIVER','ISLAND'] as const;
export type Biome=typeof BIOMES[number];
export type AnimalType='AQUATIC'|'GREEN'|'DESERT';
export type RobotCategory='SCHOOL'|'UNI';
export type Placement='TARGET_OVERLAP'|'INSIDE_NO_OVERLAP'|'ZERO';
export interface AnimalCount{
 type:AnimalType; location:Biome|'SUMMIT'|'OUTSIDE'; placement:Placement; count:number;
}
export interface AnimalFacts{observations:readonly AnimalCount[];brownOnSummit:boolean|null}
const INVENTORY:Record<AnimalType,number>={AQUATIC:10,GREEN:10,DESERT:5};
const CORRECT:Record<Biome,AnimalType>={SEA:'AQUATIC',FOREST:'GREEN',DESERT:'DESERT',RIVER:'AQUATIC',ISLAND:'GREEN'};
export interface AnimalResult{
 net:number;balance:number;correct:Record<Biome,number>;targetCount:number;correctCount:number;wrongCount:number;summitAwarded:boolean;reviewReasons:string[];
}
/** G09/G10/G11/G14; judge observes stable direct contact, whole-base position and actual overlap.
 * The ZERO placement represents border/held/supported/outside; no penalty or balance credit.
 * Counts are mutually exclusive cells (not point totals). */
export function scoreAnimals(category:RobotCategory,facts:AnimalFacts):AnimalResult{
 if(!['SCHOOL','UNI'].includes(category)||!Array.isArray(facts.observations)||facts.observations.length>100)throw Error('ANIMAL_FACTS_INVALID');
 if(facts.brownOnSummit!==null&&typeof facts.brownOnSummit!=='boolean')throw Error('SUMMIT_STATE_INVALID');
 if(category==='SCHOOL'&&facts.brownOnSummit===true)throw Error('BROWN_NOT_IN_SCHOOL');
 const inventory:Record<AnimalType,number>={AQUATIC:0,GREEN:0,DESERT:0};
 const correct:Record<Biome,number>={SEA:0,FOREST:0,DESERT:0,RIVER:0,ISLAND:0};
 const cells=new Set<string>(),reviewReasons:string[]=[];
 let net=0,wrongCount=0,targetCount=0,summitCandidates=0;
 for(const cell of facts.observations as readonly AnimalCount[]){
  if(!cell||!Object.hasOwn(INVENTORY,cell.type)||!([...BIOMES,'SUMMIT','OUTSIDE'] as string[]).includes(cell.location)||!['TARGET_OVERLAP','INSIDE_NO_OVERLAP','ZERO'].includes(cell.placement)||!Number.isSafeInteger(cell.count)||cell.count<=0)throw Error('ANIMAL_CELL_INVALID');
  const key=[cell.type,cell.location,cell.placement].join(':');if(cells.has(key))throw Error('ANIMAL_CELL_DUPLICATE');cells.add(key);
  inventory[cell.type]+=cell.count;if(inventory[cell.type]>INVENTORY[cell.type])throw Error('ANIMAL_INVENTORY_EXCEEDED');
  if(cell.placement==='ZERO')continue;
  if(cell.location==='OUTSIDE')throw Error('OUTSIDE_ANIMAL_MUST_BE_ZERO');
  if(cell.location==='SUMMIT'){
   if(cell.type!=='GREEN'){wrongCount+=cell.count;net-=5*cell.count}
   else if(cell.placement==='TARGET_OVERLAP')summitCandidates+=cell.count;
   continue; // extra correct green animals or outside summit target: zero.
  }
  if(cell.type!==CORRECT[cell.location]){wrongCount+=cell.count;net-=5*cell.count;continue}
  correct[cell.location]+=cell.count;
  if(cell.placement==='TARGET_OVERLAP'){targetCount+=cell.count;net+=(category==='SCHOOL'?5:6)*cell.count}
  else net+=3*cell.count;
 }
 if(category==='UNI'&&facts.brownOnSummit===null)reviewReasons.push('SUMMIT_BROWN_STATE_REQUIRED');
 const summitAwarded=summitCandidates>0&&(category==='SCHOOL'||facts.brownOnSummit===false);
 if(summitAwarded){correct.FOREST++;targetCount++;net+=category==='SCHOOL'?8:14}
 const correctCount=Object.values(correct).reduce((a,b)=>a+b,0);
 const balanced=wrongCount===0&&correct.SEA>0&&BIOMES.every(b=>correct[b]===correct.SEA);
 const balance=balanced?(targetCount===0?5:targetCount*2>correctCount?25:15):0;
 return {net,balance,correct,targetCount,correctCount,wrongCount,summitAwarded,reviewReasons};
}
