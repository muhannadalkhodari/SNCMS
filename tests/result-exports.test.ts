import {test} from 'node:test';import assert from 'node:assert/strict';import {exportCsv,exportXlsx,exportSheets,verifyExport,type ExportRelease} from '../src/core/results/exports.ts';
const release:ExportRelease={revision:3,updatedAt:'2027-01-01T00:00:00.000Z',syntheticOnly:true,projection:{category:'SCHOOL',teams:[{teamCode:'T-001',teamName:'=اختبار "آمن"',robotics:'75.00',research:'90.00',social:'70.00',overall:'78.50',complete:true,ranks:{OVERALL:1,ROBOTICS:1,RESEARCH:1,SOCIAL:1}}],awards:[{track:'OVERALL',place:1,teamCode:'T-001',teamName:'=اختبار "آمن"'}],camp:[{basis:'OVERALL',teamCode:'T-001',teamName:'=اختبار "آمن"'}]}};
test('deterministic Arabic CSV/XLSX export with revision integrity, safe cell encoding and reimport check',async()=>{
 const csv=await exportCsv(release,'s','c'),xlsx=await exportXlsx(release,'s','c'),meta=await exportSheets(release,'s','c');assert.equal(meta.sheets.length,4);assert.equal(meta.digest.length,64);assert.deepEqual([...csv.slice(0,3)],[239,187,191]);
 const text=new TextDecoder().decode(csv);assert.match(text,/'=اختبار ""آمن""/);assert.match(text,/78.50/);assert.match(text,new RegExp(meta.digest));assert.deepEqual([...xlsx.slice(0,4)],[80,75,3,4]);
 assert.equal(await verifyExport(csv,'csv',release,'s','c'),true);assert.equal(await verifyExport(xlsx,'xlsx',release,'s','c'),true);assert.equal(await verifyExport(csv,'csv',{...release,revision:4},'s','c'),false);
 const tampered=xlsx.slice();tampered[100]=tampered[100]!^1;assert.equal(await verifyExport(tampered,'xlsx',release,'s','c'),false);
});
