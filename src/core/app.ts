import {productRoutes,type ProductRuntime} from './product/http.ts';
import {bodyLimit} from 'hono/body-limit';
import { Hono } from 'hono';
import { authRoutes, type AuthOptions } from './auth/http.ts';
import {registrationRoutes,type RegistrationRuntime} from './registration/http.ts';
import {roboticsRoutes,type RoboticsRuntime} from './robotics/http.ts';
import {evaluationRoutes,type EvaluationRuntime} from './evaluation/http.ts';
export type RuntimeMode = 'local' | 'worker';
export interface AppConfig {
  readonly mode: RuntimeMode;
  readonly version: string;
  readonly auth?: AuthOptions;
  readonly product?: ProductRuntime;
  readonly registration?: RegistrationRuntime;
  readonly robotics?: RoboticsRuntime;
  readonly evaluation?: EvaluationRuntime;
}
/** Portable transport with authenticated scoped synthetic routes; deployment activation is separate. */
export function createApp(config: AppConfig) {
  const app = new Hono();
  app.use('/api/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options','DENY');
    c.header('Permissions-Policy','camera=(self), microphone=(), geolocation=()');
  });
  app.use('/api/*',async(c,next)=>{
    const path=c.req.path,max=path.startsWith('/api/v1/paper/')&&path.endsWith('/scan')?24_000_000:path.startsWith('/api/v1/registration/')?4_000_000:512_000;
    return bodyLimit({maxSize:max,onError:c=>c.json({error:'REQUEST_TOO_LARGE'},413)})(c,next);
  });
  app.get('/api/v1/health', c =>
    c.json({ service: 'SNCMS', status: 'ok', mode: config.mode, version: config.version })
  );
  if(config.auth&&config.product)app.route('/api/v1/product',productRoutes(config.auth,config.product));
  if (config.auth) app.route('/api/v1/auth', authRoutes(config.auth));
  if(config.auth&&config.registration&&config.mode==='local')app.route('/api/v1/registration',registrationRoutes(config.auth,{...config.registration,requirePrivateReceipt:!!config.product}));
  if(config.auth&&config.robotics)app.route('/api/v1/robotics',roboticsRoutes(config.auth,config.robotics));
  if(config.auth&&config.evaluation)app.route('/api/v1/evaluation',evaluationRoutes(config.auth,config.evaluation));
  app.notFound(c => c.json({ error: 'NOT_FOUND' }, 404));
  app.onError((_error, c) => c.json({ error: 'INTERNAL_ERROR' }, 500));
  return app;
}
