import {bounded,decimal,exact,frac,multipleOf,plus,type Exact} from './exact.ts';
export const SOCIAL_MAX={task:7,work:7,clarity:5,accuracy:3} as const;
export interface SocialCriteria {task:string;work:string;clarity:string;accuracy:string;mention:boolean;bothTags:boolean;description:boolean}
export function socialRubric(value:unknown):{criteria:SocialCriteria;score:Exact}{
 const keys=['task','work','clarity','accuracy','mention','bothTags','description'] as const;
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||!keys.every(k=>Object.hasOwn(value,k)))throw Error('SOCIAL_CRITERIA_INVALID');
 const v=value as Record<string,unknown>;for(const key of ['task','work','clarity','accuracy'] as const)if(typeof v[key]!=='string')throw Error('SOCIAL_CRITERIA_INVALID');
 for(const key of ['mention','bothTags','description'] as const)if(typeof v[key]!=='boolean')throw Error('SOCIAL_CRITERIA_INVALID');
 const criteria:SocialCriteria={task:v.task as string,work:v.work as string,clarity:v.clarity as string,accuracy:v.accuracy as string,mention:v.mention as boolean,bothTags:v.bothTags as boolean,description:v.description as boolean};
 let total=frac(BigInt(+criteria.mention+ +criteria.bothTags+ +criteria.description));
 for(const [key,max] of Object.entries(SOCIAL_MAX) as [keyof typeof SOCIAL_MAX,number][])total=plus(total,bounded(criteria[key],max));
 return {criteria,score:exact(total)};
}
export function criterionQuantumValid(criteria:SocialCriteria,quantum:string|undefined){
 return (Object.keys(SOCIAL_MAX) as (keyof typeof SOCIAL_MAX)[]).every(k=>quantum?multipleOf(decimal(criteria[k]),decimal(quantum)):decimal(criteria[k]).d===1n);
}
