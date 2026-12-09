import {createClient} from '@supabase/supabase-js';
import { tool, type Tool } from 'ai';
import { z } from 'zod';
import { automaticFinancingBanks, financingConsentQuestion, manualLiveSchema, manualVehicleSchema } from '@aula-agente/shared';
import { CredProManualClient, decryptCpf, encryptCpf, getAdminClient, hashCpf } from '@aula-agente/database';

type Context={conversationId:string;organizationId:string;contactId:string};
const vehicleInput=manualVehicleSchema.omit({source:true,placa:true}).extend({
  source:z.enum(['stock','external']),
  // Raw plates are never tool arguments. A customer can send the plate by itself.
  useCustomerPlate:z.boolean().default(false),
});
export function createPrepareFinancingTool(context:Context):Tool{
 return tool({
  description:'No atendimento de financiamento, após registrar a qualificação, use os dados reais do veículo escolhido (estoque ou avulso) para preparar a autorização. Nunca estime dados. Se o cliente informou placa, peça que envie apenas a placa em mensagem de texto. Quando a ferramenta devolver uma pergunta, envie-a exatamente como retornada, sozinha. Não liste bancos nem exija palavra específica. O sistema registra a resposta direta do cliente. Pode encaminhar ao consultor enquanto os bancos respondem. Resultados são internos.',
  inputSchema:vehicleInput,
  execute:async input=>{
   try {
    const db=getAdminClient(), {organizationId:org,conversationId:conversation,contactId:contact}=context;
    const [q,c,s]=await Promise.all([
     db.from('conversation_qualifications').select('cpf_encrypted,birth_date,has_driver_license,product_model,down_payment_amount,opportunity_id').eq('organization_id',org).eq('conversation_id',conversation).eq('contact_id',contact).maybeSingle(),
     db.from('wa_contacts').select('phone,name').eq('id',contact).eq('organization_id',org).maybeSingle(),
     db.from('manual_financing_settings').select('enabled,mode,revision,account_hash,banks,credentials_encrypted').eq('organization_id',org).maybeSingle()
    ]);
    if(!s.data?.enabled||s.data.mode!=='live')return 'Consulta automática indisponível. Encaminhe ao vendedor.';
    if(!c.data||!q.data?.cpf_encrypted||!q.data.opportunity_id||q.data.down_payment_amount==null||!q.data.product_model)return 'Complete a qualificação do negócio antes de preparar a ficha.';
    const {useCustomerPlate,...details}=input;
    const {source,...fields}=details;
    let placa:string|undefined;
    if(useCustomerPlate){
     const res=await db.from('messages').select('content').eq('organization_id',org).eq('conversation_id',conversation).eq('role','contact').order('created_at',{ascending:false}).limit(1);
     placa=res.data?.map(m=>m.content.trim()).find(v=>/^[a-z]{3}-?\d[a-z0-9]\d{2}$/i.test(v));
     if(!placa)return 'Peça ao cliente a placa correta em uma mensagem de texto separada.';
    }
    if(source==='stock'){
     const url=process.env.CATALOG_SUPABASE_URL,key=process.env.CATALOG_SUPABASE_ANON_KEY;
     if(process.env.CATALOG_ORGANIZATION_ID!==org||!url||!key)return 'O estoque não está disponível para esta organização. Encaminhe ao vendedor.';
     const catalog=createClient(url,key,{auth:{persistSession:false}});
     const match=await catalog.from('vehicles').select('id').eq('status','available').eq('tipo',fields.tipo).eq('marca',fields.marca).eq('modelo',fields.modelo).eq('ano',fields.ano).eq('preco',fields.preco).limit(2);
     if(match.error||match.data?.length!==1)return 'Confirme com o vendedor o veículo e o preço do estoque.';
    }
    const vehicle=manualVehicleSchema.parse({...fields,source:'external',placa});
    if(/[\r\n?]/.test(fields.marca+fields.modelo+(fields.versao??'')))return 'Confira a descrição do veículo.';
    const down=Number(q.data.down_payment_amount);
    if(!Number.isFinite(down)||down<0||down>=vehicle.preco)return 'Confirme a entrada e o preço com o cliente.';
    let phone=String(c.data.phone).replace(/\D/g,'');
    if(phone.length>11 && phone.startsWith('55'))phone=phone.slice(2);
    const customer={name:c.data.name,cpf:decryptCpf(q.data.cpf_encrypted),phone,birthDate:q.data.birth_date,hasDriverLicense:q.data.has_driver_license};
    const validCustomer=manualLiveSchema.shape.customer.safeParse(customer);
    if(!validCustomer.success)return 'Confira nome, CPF, nascimento, celular e CNH do titular.';
    const settings=s.data;
    const gate=await db.rpc('manual_financing_gate',{p_org:org,p_case:null,p_account:settings.account_hash,p_action:'test'});
    if(gate.error||!gate.data)return 'Disponibilidade bancária ocupada. Tente preparar a ficha novamente em instantes.';
    const credentials=JSON.parse(decryptCpf(settings.credentials_encrypted));
    const directory=await new CredProManualClient('live',credentials.key).banks();
    const banks=automaticFinancingBanks(settings.banks,directory,vehicle);
    if(!banks.length)return 'Nenhum banco configurado está disponível para este veículo. Encaminhe ao vendedor.';
    const desiredCredit=Math.round((vehicle.preco-down)*100)/100;
    const application={customer:validCustomer.data,vehicle:{...vehicle,source},desiredCredit,downPayment:down,banks};
    const question=financingConsentQuestion([vehicle.marca,vehicle.modelo,vehicle.versao].filter(Boolean).join(' '),vehicle.ano,down,{price:vehicle.preco,condicao:vehicle.condicao});
    const saved=await db.rpc('prepare_conversation_financing',{p_org:org,p_conversation:conversation,p_opportunity:q.data.opportunity_id,p_revision:settings.revision,p_banks:banks,p_question:question,p_application:encryptCpf(JSON.stringify(application)),p_fingerprint:hashCpf(JSON.stringify({application,question}))});
    if(saved.error||!saved.data)return 'Ficha já encaminhada ou negócio indisponível. Confira com o vendedor.';
    return question;
   } catch {return 'Não foi possível preparar a ficha. Encaminhe ao vendedor.';}
  }
 });
}
