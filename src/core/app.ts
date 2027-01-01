import { Hono } from 'hono';
export type RuntimeMode = 'local' | 'worker';
export interface AppConfig {
  readonly mode: RuntimeMode;
  readonly version: string;
}
/**
 * Minimal portable transport. No credentials, participant data, or administrative
 * operations are exposed. Stateful endpoints are deliberately deferred to T008+
 * and must enforce auth/RBAC, scope, revisions, and authority epoch.
 */
export function createApp(config: AppConfig) {
  const app = new Hono();
  app.use('/api/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
  });
  app.get('/api/v1/health', c =>
    c.json({ service: 'SNCMS', status: 'ok', mode: config.mode, version: config.version })
  );
  app.notFound(c => c.json({ error: 'NOT_FOUND' }, 404));
  app.onError((_error, c) => c.json({ error: 'INTERNAL_ERROR' }, 500));
  return app;
}
