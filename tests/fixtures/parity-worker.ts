import { parityProbe } from './parity-probe.ts';
import { D1DatabaseAdapter, type D1Binding } from '../../src/worker/db/d1.ts';
export default {
  async fetch(request:Request,env:{DB:D1Binding}){
    if(request.method!=='POST')return new Response('test only',{status:405});
    const fixture=await request.json() as Parameters<typeof parityProbe>[1];
    return Response.json(await parityProbe(new D1DatabaseAdapter(env.DB),fixture));
  }
};
