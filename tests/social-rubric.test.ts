import {test} from 'node:test';import assert from 'node:assert/strict';import {socialRubric,criterionQuantumValid} from '../src/core/evaluation/social.ts';import {frac,exact} from '../src/core/evaluation/exact.ts';
const sample={task:'6',work:'4',clarity:'5',accuracy:'3',mention:true,bothTags:true,description:true};
test('verified research video example 21/25, three independent publish flags, exact limits',()=>{
 assert.deepEqual(socialRubric(sample).score,exact(frac(21n)));
 assert.deepEqual(socialRubric({...sample,task:'7',work:'7'}).score,exact(frac(25n)));
 assert.deepEqual(socialRubric({...sample,mention:false,bothTags:false}).score,exact(frac(19n)));
 assert.throws(()=>socialRubric({...sample,task:'7.01'}),/BOUND/);
 assert.throws(()=>socialRubric({...sample,bothTags:1}),/INVALID/);
 assert.throws(()=>socialRubric({...sample,score:25}),/INVALID/);
 assert.equal(criterionQuantumValid({...sample,work:'4.5'},undefined),false);
 assert.equal(criterionQuantumValid({...sample,work:'4.5'},'0.5'),true);
});
