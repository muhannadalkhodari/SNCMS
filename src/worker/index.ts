import { createApp } from '../core/app.ts';
import { D1DatabaseAdapter, type D1Binding } from './db/d1.ts';
import { AuthService } from '../core/auth/service.ts';
export default {
  fetch(request:Request,env:{DB?:D1Binding;AUTH_ORIGIN?:string}){
    const auth=env.DB&&env.AUTH_ORIGIN?{service:new AuthService(new D1DatabaseAdapter(env.DB)),origin:env.AUTH_ORIGIN,secureCookies:true}:undefined;
    const app=createApp({mode:'worker',version:'0.1.0',...(auth?{auth}:{})});
    return app.fetch(request);
  }
};
