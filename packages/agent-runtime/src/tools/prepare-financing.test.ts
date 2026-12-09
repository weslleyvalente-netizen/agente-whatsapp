import {afterEach,it,expect,vi} from 'vitest';
import {createPrepareFinancingTool,matchFinancingIntake} from './prepare-financing.js';
const mock=vi.hoisted(()=>({banks:vi.fn(),rpc:vi.fn(),rows:{} as Record<string,any>}));
vi.mock('@aula-agente/database',async original=>({
 ...await original<typeof import('@aula-agente/database')>(),
 getAdminClient:()=>({rpc:mock.rpc,from:(table:string)=>{
  const q:any={select:()=>q,eq:()=>q,in:()=>q,gte:()=>q,order:()=>q,limit:async()=>({data:mock.rows[table]??[]}),maybeSingle:async()=>({data:mock.rows[table]})};return q;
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
 expect(out).toContain('bancos parceiros para análise de crédito');expect(out).not.toMatch(/CredPro|Bradesco Turbo|AUTORIZO/i);expect(out).not.toMatch(/52998224725|5511999991111|fixture|\bBV\b|\bPAN\b/);
 expect(mock.rpc).toHaveBeenLastCalledWith('prepare_conversation_financing',expect.objectContaining({p_banks:['Bradesco Turbo'],p_question:out,p_application:'<encrypted>'}));
});

const question='Posso enviar sua ficha aos bancos parceiros para análise de crédito da compra de Honda CG?';
const prompt=question+' Se estiver de acordo, me envie seu CPF e sua data de nascimento.';
const msg=(role:string,content:string,id:string)=>({role,content,id,evolution_message_id:id,media_type:'text',metadata:null});
it.each([
 [['529.982.247-25','01/01/1990'],true],
 [['Sim, CPF: 52998224725, nascimento: 01/01/1990'],true],
 [['Não envie, CPF 52998224725, 01/01/1990'],false],
 [['52998224725','02/01/1990'],false],
 [['CPF da minha irmã: 52998224725, 01/01/1990'],false],
 [['52998224725'],false],
] as const)('only accepts the requested identity in context (%#)',(values,ok)=>{
 const messages=[...values.map((text,i)=>msg('contact',text,String(i))).reverse(),msg('agent',prompt,'prompt')];
 expect(Boolean(matchFinancingIntake(messages,question,'52998224725','1990-01-01'))).toBe(ok);
 expect(matchFinancingIntake(messages,'Outra moto?','52998224725','1990-01-01')).toBeUndefined();
});


it('asks once before collection, then passes verified message IDs for the same quote',async()=>{
 const quote={source:'external',tipo:'moto',marca:'Honda',modelo:'CG 160',condicao:'novo',ano:2026,preco:18000,useCustomerPlate:false};
 mock.rows.wa_contacts={name:null,phone:'5511999991111'};
 const qualification={opportunity_id:'opp',product_model:'CG 160',down_payment_amount:4000};
 mock.rows.conversation_qualifications=qualification;
 mock.rows.manual_financing_settings={enabled:true,mode:'live',revision:'rev',account_hash:'account',banks:['Bradesco Turbo'],credentials_encrypted:'{"key":"fixture"}'};
 mock.banks.mockResolvedValue([{bank:'Bradesco Turbo',available:true,zeroKm:true}]);
 mock.rpc.mockResolvedValue({data:true});
 const execute=createPrepareFinancingTool({contactId:'ct',conversationId:'conv',organizationId:'org'}).execute as Function;
 const invitation=await execute(quote);
 expect(invitation).toContain('Se estiver de acordo, me envie seu CPF e sua data de nascimento.');
 expect(invitation).not.toMatch(/CredPro|Bradesco/i);
 expect(mock.banks).not.toHaveBeenCalled();expect(mock.rpc).not.toHaveBeenCalled();
 mock.rows.messages=[msg('contact','01/01/1990','date'),msg('contact','52998224725','cpf'),msg('agent',invitation,'question')];
 mock.rows.conversation_qualifications={...qualification,cpf_encrypted:'52998224725',birth_date:'1990-01-01'};
 expect(await execute(quote)).toContain('Ficha encaminhada');
 expect(mock.rpc).toHaveBeenLastCalledWith('accept_financing_intake',expect.objectContaining({p_prompt:'question',p_replies:['cpf','date']}));
});
