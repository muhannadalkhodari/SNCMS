import { serve } from '@hono/node-server';
import { createApp } from '../core/app.ts';
const port = Number(process.env.PORT ?? '8787');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
// Loopback-only development server; production LAN bind/TLS planned in T046.
const app = createApp({ mode: 'local', version: '0.1.0' });
serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, info => {
  console.log('SNCMS local test server on 127.0.0.1:' + info.port);
});
