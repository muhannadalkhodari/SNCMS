import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
test('bundled worker in local workerd simulator', async()=>{
  const bundled=await build({entryPoints:['src/worker/index.ts'], bundle:true,format:'esm',platform:'neutral',write:false});
  const contents=bundled.outputFiles[0]?.text;
  assert.ok(contents);
  const runtime=new Miniflare({
    host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,telemetry:{enabled:false},
    workers:[{ config:{name:'sncms-local-test',compatibilityDate:'2026-12-01',manifest:{mainModule:'worker.mjs',modules:{'worker.mjs':{type:'esm',contents}}}}}]
  });
  try {
    const r=await runtime.dispatchFetch('http://localhost/api/v1/health');
    assert.equal(r.status,200);
    assert.deepEqual(await r.json(),{service:'SNCMS',status:'ok',mode:'worker',version:'0.1.0'});
  }finally{await runtime.dispose();}
});
