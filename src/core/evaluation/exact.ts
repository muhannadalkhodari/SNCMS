export interface Fraction{n:bigint;d:bigint}
export interface Exact{numerator:string;denominator:string}
const abs=(x:bigint)=>x<0n?-x:x;
function gcd(a:bigint,b:bigint){a=abs(a);b=abs(b);while(b!==0n){const t=a%b;a=b;b=t}return a||1n}
export function frac(n:bigint,d=1n):Fraction{if(d===0n)throw Error('DIVIDE_BY_ZERO');const g=gcd(n,d)*(d<0n?-1n:1n);return {n:n/g,d:d/g}}
export const plus=(a:Fraction,b:Fraction)=>frac(a.n*b.d+b.n*a.d,a.d*b.d);
export const minus=(a:Fraction,b:Fraction)=>frac(a.n*b.d-b.n*a.d,a.d*b.d);
export const times=(a:Fraction,b:Fraction)=>frac(a.n*b.n,a.d*b.d);
export const over=(a:Fraction,b:Fraction)=>frac(a.n*b.d,a.d*b.n);
export const compare=(a:Fraction,b:Fraction)=>a.n*b.d<b.n*a.d?-1:a.n*b.d>b.n*a.d?1:0;
export const exact=(a:Fraction):Exact=>({numerator:String(a.n),denominator:String(a.d)});
export function fromExact(x:Exact):Fraction{if(!/^-?\d{1,80}$/.test(x.numerator)||!/^\d{1,80}$/.test(x.denominator))throw Error('INVALID_EXACT');return frac(BigInt(x.numerator),BigInt(x.denominator))}
export function decimal(value:string):Fraction{
 if(typeof value!=='string'||!/^\d{1,6}(\.\d{1,12})?$/.test(value))throw Error('INVALID_DECIMAL');
 const [whole,fraction='']=value.split('.');return frac(BigInt(whole!+fraction),10n**BigInt(fraction.length));
}
export function bounded(value:string,max:number){const x=decimal(value);if(compare(x,frac(BigInt(max)))>0)throw Error('SCORE_BOUND');return x}
export function display(x:Fraction,places=2){
 if(!Number.isInteger(places)||places<0||places>8)throw Error('DISPLAY_PRECISION');
 const scale=10n**BigInt(places),u=abs(x.n)*scale,rounded=(u+x.d/2n)/x.d,sign=x.n<0n&&rounded!==0n?'-':'';
 const s=String(rounded).padStart(places+1,'0');return places?sign+s.slice(0,-places)+'.'+s.slice(-places):sign+s;
}
export function multipleOf(x:Fraction,step:Fraction){if(step.n<=0n)throw Error('INVALID_QUANTUM');return over(x,step).d===1n}
