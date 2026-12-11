import {afterEach,expect,it,vi} from 'vitest';
import {encryptCpf,type SupabaseClient} from '@aula-agente/database';
import {runMonthEndFinancing} from './month-end-financing.js';

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();});
it.each(['ok','unknown','disabled','already_claimed'])('paid creation obeys policy and durable claim: %s',async(mode)=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-30T15:00:00Z'));
 vi.stubEnv('QUALIFICATION_CPF_ENCRYPTION_KEY','ab'.repeat(32));
 vi.stubEnv('QUALIFICATION_CPF_HASH_PEPPER','test-only-long-pepper');
 vi.stubEnv('CREDPRO_MONTH_END_POLICIES',JSON.stringify(mode==='disabled'?{}:{org:{banks:[{bank:'C6',minDays:0}],calendar:{holidays:['2026-12-31'],years:[2026]}}}));
 const credentials=encryptCpf(JSON.stringify({key:'cpk_live_syntheticTest',banks:[{bank:'C6',username:'fixture',password:'fixture'}]}));
 const application=encryptCpf(JSON.stringify({banks:['C6'],customer:{cpf:'11111111119'},vehicle:{tipo:'carro',condicao:'usado',modelo:'Gol'}}));
 const root={id:'root',organization_id:'org',submitted_at:'2026-12-01T12:00:00Z',banks:['C6'],application_encrypted:application};
 const mutations:unknown[]=[];
 const from=(table:string)=>{
  let polling=false,update=false;
  const q:any={select:()=>q,eq:()=>q,is:()=>q,order:()=>q,limit:()=>q,in:()=>q,lt:()=>q,not:()=>{polling=true;return q;},
   update:(patch:unknown)=>{mutations.push(patch);update=true;return q;},
   maybeSingle:async()=>({data:{banks:['C6'],revision:'revision',credentials_encrypted:credentials}}),
   then:(resolve:any)=>resolve({data:table==='manual_financing_cases'&&!polling&&!update?[root]:[]})};
  return q;
 };
 const rpc=vi.fn(async(name:string)=>({data:name==='claim_financing_requery'?(mode==='already_claimed'?null:'child'):true}));
 const fetcher=vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='GET')return Response.json({bancos:[{banco:'C6',disponivel_agora:true}]});
  if(mode==='unknown')throw Error('transport');
  return Response.json({consulta_id:42,status:'processando'});
 });
 vi.stubGlobal('fetch',fetcher);
 const sweep=runMonthEndFinancing({from,rpc} as unknown as SupabaseClient);
 await vi.runAllTimersAsync();await sweep;
 expect(fetcher.mock.calls.filter(call=>call[1].method==='POST')).toHaveLength(['ok','unknown'].includes(mode)?1:0);
 if(mode==='ok')expect(rpc).toHaveBeenCalledWith('manual_financing_register',expect.objectContaining({p_provider:42}));
 if(mode==='unknown')expect(mutations).toContainEqual({state:'creation_unknown',error_code:'creation_unknown'});
});
