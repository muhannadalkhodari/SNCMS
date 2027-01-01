import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/core/app.ts';
for (const mode of ['local','worker'] as const) {
  test(mode + ' health only', async () => {
    const app = createApp({ mode, version:'0.1.0' });
    const response = await app.request('/api/v1/health');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.deepEqual(await response.json(), {service:'SNCMS',status:'ok',mode,version:'0.1.0'});
    assert.equal((await app.request('/api/v1/teams')).status,404);
    assert.equal((await app.request('/api/v1/health',{method:'POST'})).status,404);
  });
}
