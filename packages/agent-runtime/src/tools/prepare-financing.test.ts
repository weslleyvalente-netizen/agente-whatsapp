import {afterEach,it,expect,vi} from 'vitest';
import {createPrepareFinancingTool} from './prepare-financing.js';
const mock=vi.hoisted(()=>({banks:vi.fn(),rpc:vi.fn(),rows:{} as Record<string,any>}));
vi.mock('@aula-agente/database',async original=>({
 ...await original<typeof import('@aula-agente/database')>(),
 getAdminClient:()=>({rpc:mock.rpc,from:(table:string)=>{
  const q:any={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:mock.rows[table]})};return q;
 }}),
 decryptCpf:(s:string)=>s,encryptCpf:()=>'<encrypted>',hashCpf:()=>'<fingerprint>',
 CredProManualClient:class{banks=mock.banks;}
}));
afterEach(()=>vi.clearAllMocks());
it('prepares one exact question for all eligible banks without exposing identity or credentials to the model',async()=>{
 mock.rows.wa_contacts={name:'Pessoa de teste',phone:'5511999991111'};
 mock.rows.conversation_qualifications={cpf_encrypted:'52998224725',birth_date:'1990-01-01',has_driver_license:true,opportunity_id:'opp',product_model:'CG 160',down_payment_amount:4000};
 mock.rows.manual_financing_settings={enabled:true,mode:'live',revision:'revision',account_hash:'account',banks:['PAN','BV','Bradesco Turbo'],credentials_encrypted:'{"key":"fixture"}'};
 mock.banks.mockResolvedValue([{bank:'PAN',available:true,zeroKm:false},{bank:'BV',available:true,zeroKm:false},{bank:'Bradesco Turbo',available:true,zeroKm:true}]);
 mock.rpc.mockResolvedValue({data:true});
 const tool=createPrepareFinancingTool({contactId:'contact',conversationId:'conversation',organizationId:'org'});
 const out=await (tool.execute as Function)({source:'external',tipo:'moto',marca:'Honda',modelo:'CG 160',condicao:'novo',ano:2026,preco:18000,useCustomerPlate:false});
 expect(out).toContain('bancos parceiros para uma análise de crédito');expect(out).not.toMatch(/Bradesco Turbo|AUTORIZO/i);expect(out).not.toMatch(/52998224725|5511999991111|fixture|\bBV\b|\bPAN\b/);
 expect(mock.rpc).toHaveBeenLastCalledWith('prepare_conversation_financing',expect.objectContaining({p_banks:['Bradesco Turbo'],p_question:out,p_application:'<encrypted>'}));
});
