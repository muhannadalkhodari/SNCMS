import {test} from 'node:test';import assert from 'node:assert/strict';import {csvSnapshot} from '../src/web/import-csv.ts';
test('CSV import preserves Arabic, commas, newlines, quoted values and leading zeroes',()=>{
 assert.deepEqual(csvSnapshot('\uFEFFname,phone,description\r\n"فريق، أ",0900000000,"he said ""yes""\nsecond line"\r\n'),{headers:['name','phone','description'],rows:[{values:['فريق، أ','0900000000','he said "yes"\nsecond line']}]});
 assert.throws(()=>csvSnapshot('a,b\n"bad,b'));
});
