import { createApp } from '../core/app.ts';
import { D1DatabaseAdapter, type D1Binding } from './db/d1.ts';
import { AuthService } from '../core/auth/service.ts';
export default {
  fetch(request:Request,env:{DB?:D1Binding;AUTH_ORIGIN?:string;SNCMS_SYNTHETIC_PRODUCT?:string}){
    const db=env.DB?new D1DatabaseAdapter(env.DB):undefined;
    const auth=db&&env.AUTH_ORIGIN?{service:new AuthService(db),origin:env.AUTH_ORIGIN,secureCookies:true}:undefined;
    const app=createApp({mode:'worker',version:'0.1.0',...(auth?{auth}:{}),...(db&&auth&&env.SNCMS_SYNTHETIC_PRODUCT==='1'?{robotics:{db,authority:'CLOUD',syntheticOnly:true,requireReadiness:true},evaluation:{db,authority:'CLOUD',syntheticOnly:true},product:{db,authority:'CLOUD',syntheticOnly:true}}:{})});
    return app.fetch(request);
  }
};
