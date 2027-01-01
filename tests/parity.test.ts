import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { SqliteDatabase } from '../src/local/db/sqlite.ts';
import { parityProbe } from './fixtures/parity-probe.ts';

test('same read models and reference scores in Node SQLite and actual Worker D1',async()=>{
  const fixture=JSON.parse(await readFile(new URL('../fixtures/rule-fixtures-2027.json',import.meta.url),'utf8')) as Parameters<typeof parityProbe>[1];
  const db=new SqliteDatabase(':memory:');
  const local=await (async()=>{try{return await parityProbe(db,fixture)}finally{db.close()}})();
  assert.deepEqual(local.scores,fixture.scoreFixtures.map(f=>f.expected));
  const bundled=await build({entryPoints:['tests/fixtures/parity-worker.ts'],bundle:true,format:'esm',platform:'neutral',write:false});
  const contents=bundled.outputFiles[0]?.text;assert.ok(contents);
  const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},workers:[{config:{name:'parity-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents}}},env:{DB:{type:'d1',id:'00000000-0000-0000-0000-000000000000'}}}}]});
  try{
    const response=await mf.dispatchFetch('http://localhost/parity',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(fixture)});
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),local);
  }finally{await mf.dispose()}
});
