import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {encryptCpf,type SupabaseClient} from '@aula-agente/database';
import {processConversationFinancing} from './conversation-financing.js';
function fixture(){
 const row={id:'case',organization_id:'org',state:'prepared',provider_id:null as number|null,submitted_at:null,account_hash:'hash',banks:['BV'],credentials_encrypted:encryptCpf(JSON.stringify({key:'cpk_live_fake_key_123',banks:[{bank:'BV',username:'fake',password:'fake'}]})),application_encrypted:encryptCpf(JSON.stringify({customer:{name:'Fictício'},vehicle:{modelo:'CG',marca:'Honda',ano:2020},banks:['BV']}))};
 let results:unknown;
 const db={rpc:vi.fn(async(name:string,args:any)=>{
  if(name==='accept_conversation_financing')return {data:row.id};
  if(name==='start_conversation_financing'){if(row.state!=='prepared')return {data:false};row.state='submitting';}
  if(name==='manual_financing_register'){row.state='processing';row.provider_id=args.p_provider;}
  if(name==='manual_financing_finish'){row.state='completed';results=args.p_results;}
  return {data:true};
 }),from:()=>{let patch:any;const q:any={select:()=>q,eq:()=>q,single:async()=>({data:{...row}}),update:(p:any)=>{patch=p;return q;},then:(cb:any)=>{Object.assign(row,patch);return Promise.resolve(cb({error:null}));}};return q;}};
 return {db:db as unknown as SupabaseClient,row,getResults:()=>results};
}
beforeEach(()=>vi.stubEnv('QUALIFICATION_CPF_ENCRYPTION_KEY','ab'.repeat(32)));
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
it('creates once, then reads the same persisted ID and stores only normalized results',async()=>{
 const f=fixture(),fetcher=vi.fn().mockResolvedValueOnce(Response.json({consulta_id:17,status:'processando'})).mockResolvedValueOnce(Response.json({consulta_id:17,status:'concluida',resultados:[{banco:'BV',status:'recusado'}]}));
 vi.stubGlobal('fetch',fetcher);
 for(let i=0;i<3;i++)await processConversationFinancing(f.db,'link');
 expect(fetcher.mock.calls.map(c=>c[1].method)).toEqual(['POST','GET']);
 expect(fetcher.mock.calls[1][0]).toMatch(/simulacoes\/17$/);
 expect(f.getResults()).toEqual([{bank:'BV',status:'rejected',providerStatus:'recusado',offers:[]}]);
});
it('cannot repeat a creation with unknown outcome',async()=>{
 const f=fixture(),fetcher=vi.fn().mockRejectedValue(Error('network'));vi.stubGlobal('fetch',fetcher);
 for(let i=0;i<2;i++)await processConversationFinancing(f.db,'link');
 expect(f.row.state).toBe('creation_unknown');expect(fetcher).toHaveBeenCalledTimes(1);
});
