import {randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {createClient} from '@supabase/supabase-js';
import {z} from 'zod';
import {bankSchema,type ManualSettingsInput,manualLiveSchema,manualSandboxSchema,manualSettingsSchema,manualVehicleDetailsSchema,manualFinancingCompatibility} from '@aula-agente/shared';
import {monthEndPlan,saoPauloDate,getAdminClient,encryptCpf,decryptCpf,hashCpf,CredProManualClient,CredProManualError} from '@aula-agente/database';
import {authMiddleware} from '../../middleware/auth.js';
import {isManager} from '../../lib/lead-visibility.js';
import {providerPayload,publicCase,sandboxApplication} from './payload.js';
const uuid=z.string().uuid();
type Params={organizationId:string;caseId:string};
const prefix='/organizations/:organizationId/manual-financing';
const seal=(v:unknown)=>encryptCpf(JSON.stringify(v));
const open=(v:string)=>JSON.parse(decryptCpf(v));

const settingsEdit=z.object({
 revision:uuid.nullable(),mode:z.enum(['live','sandbox']),enabled:z.boolean(),key:z.string().max(256).optional(),
 banks:z.array(z.object({bank:bankSchema,username:z.string().max(256).optional(),password:z.string().max(512).optional()}).strict()).max(17),
}).strict();

export default async function manualFinancingRoutes(app:FastifyInstance){
 app.addHook('onRequest',async(_req,reply)=>{reply.header('Cache-Control','no-store');});
 app.addHook('preHandler',authMiddleware);
 app.addHook('preHandler',async(req,reply)=>{
  const org=(req.params as Params).organizationId;
  if(!uuid.safeParse(org).success||!req.user.memberships.some(m=>m.organization_id===org))return reply.code(403).send({error:'Acesso restrito.'});
 });
 // Never log thrown provider/crypto/database errors or request bodies from this plugin.
 app.setErrorHandler((_error,_req,reply)=>reply.code(503).send({error:'Consulta indisponível. Confira o histórico antes de tentar novamente.'}));
 const manager=(req:FastifyRequest)=>req.user.memberships.some(m=>m.organization_id===(req.params as Params).organizationId&&isManager(m.role));
 const db=()=>getAdminClient();
 async function setting(org:string){const r=await db().from('manual_financing_settings').select('*').eq('organization_id',org).maybeSingle();if(r.error)throw Error('settings');return r.data;}
 async function owned(req:FastifyRequest){
  const p=req.params as Params;if(!uuid.safeParse(p.caseId).success)return null;
  let q=db().from('manual_financing_cases').select('*').eq('id',p.caseId).eq('organization_id',p.organizationId).not('seller_id','is',null);
  if(!manager(req))q=q.eq('seller_id',req.user.id);
  const r=await q.maybeSingle();if(r.error)throw Error('case');return r.data;
 }
 async function inventory(org:string){
  const catalogKey=process.env.CATALOG_SUPABASE_ANON_KEY||process.env.CATALOG_SUPABASE_SERVICE_ROLE_KEY;
  if(process.env.CATALOG_ORGANIZATION_ID!==org||!process.env.CATALOG_SUPABASE_URL||!catalogKey)return [];
  const c=createClient(process.env.CATALOG_SUPABASE_URL,catalogKey,{auth:{persistSession:false}});
  const r=await c.from('vehicles').select('id,marca,modelo,ano,preco,tipo').eq('status','available').order('modelo').limit(500);
  if(r.error)throw Error('inventory');return r.data??[];
 }
 app.get<{Params:Params}>(prefix,async(req)=>{
  const s=await setting(req.params.organizationId);
  let vehicles:unknown[]=[];try{vehicles=await inventory(req.params.organizationId);}catch{/* External vehicles remain available. */}
  return {canManage:manager(req),settings:s?{mode:s.mode,enabled:s.enabled,banks:s.banks,...(manager(req)?{revision:s.revision}:{})}:null,vehicles};
 });
 app.put<{Params:Params}>(prefix+'/settings',async(req,reply)=>{
  if(!manager(req))return reply.code(403).send({error:'Somente gestores podem configurar.'});
  const org=req.params.organizationId;
  const conflict=()=>reply.code(409).send({error:'A configuração mudou. Atualize a página e tente novamente.'});
  const previous=await setting(org);
  let candidate=req.body;
  if(req.body && typeof req.body==='object' && 'revision' in req.body){
   const edit=settingsEdit.safeParse(req.body);
   if(!edit.success)return reply.code(400).send({error:'Confira os campos da configuração.'});
   const changes=edit.data;
   if(changes.revision!==(previous?.revision??null))return conflict();
   // A saved secret can only be reused in its original organization and environment.
   const saved:ManualSettingsInput|undefined=previous?.mode===changes.mode?open(previous.credentials_encrypted):undefined;
   candidate={mode:changes.mode,enabled:changes.enabled,key:changes.key??saved?.key,banks:changes.banks.map(bank=>{
    const existing=saved?.banks.find(item=>item.bank===bank.bank);
    return {bank:bank.bank,username:bank.username??existing?.username,password:bank.password??existing?.password};
   })};
  }
  const parsed=manualSettingsSchema.safeParse(candidate);
  if(!parsed.success)return reply.code(400).send({error:'Confira a chave do ambiente e o usuário e a senha de cada banco novo.'});
  const v=parsed.data,banks=v.mode==='sandbox'?['PAN','C6']:v.banks.map(b=>b.bank);
  const record={organization_id:org,revision:randomUUID(),mode:v.mode,enabled:v.enabled,banks,credentials_encrypted:seal(v),account_hash:hashCpf(v.key),updated_by:req.user.id,updated_at:new Date().toISOString()};
  const table=db().from('manual_financing_settings');
  const write=previous?table.update(record).eq('organization_id',org).eq('revision',previous.revision):table.insert(record);
  const result=await write.select('revision').maybeSingle();
  if(result.error?.code==='23505'||(!result.error&&!result.data))return conflict();
  if(result.error)throw Error('save');
  return {saved:true};
 });
 app.post<{Params:Params}>(prefix+'/settings/test',async(req,reply)=>{
  if(!manager(req))return reply.code(403).send({error:'Somente gestores podem configurar.'});
  const s=await setting(req.params.organizationId);if(!s)return reply.code(409).send({error:'Salve a configuração primeiro.'});
  const gate=await db().rpc('manual_financing_gate',{p_org:req.params.organizationId,p_case:null,p_account:s.account_hash,p_action:'test'});
  if(gate.error)throw Error('gate');if(!gate.data)return reply.code(429).send({error:'Aguarde alguns segundos antes de testar.'});
  const credentials=open(s.credentials_encrypted),client=new CredProManualClient(s.mode,credentials.key);
  try{return {connected:true,banks:(await client.banks()).filter(b=>s.banks.includes(b.bank))};}catch(error){
   const messages:Record<string,string>={http_401:'A CredPro recusou a chave salva. Confira se a chave deste ambiente está ativa.',http_429:'A CredPro limitou as chamadas. Aguarde antes de testar novamente.',transport_failed:'A CredPro não respondeu ao teste de conexão. Tente novamente em alguns instantes.',sandbox_unconfirmed:'A CredPro não identificou a resposta como sandbox. O acesso de teste permanece protegido.',wrong_environment:'A CredPro respondeu em um ambiente diferente do configurado.',invalid_response:'A resposta de disponibilidade da CredPro não veio no formato esperado.'};
   return reply.code(503).send({error:error instanceof CredProManualError?(messages[error.code]??'Conexão não confirmada. Confira a chave e a disponibilidade da CredPro.'):'Conexão não confirmada. Confira a configuração.'});
  }
 });
 async function assignedConversationFinancing(org:string,conversation:string,user:string){
  if(process.env.FINANCING_AI_ENABLED!=='true'||!uuid.safeParse(conversation).success)return null;
  const lookup=await db().from('conversation_financing').select('id,opportunity_id,application_encrypted,banks,expires_at,cancelled_at,case_id,conversations!inner(assigned_to),opportunities!inner(owner_id)').eq('conversation_id',conversation).eq('organization_id',org).order('prepared_at',{ascending:false}).limit(1).maybeSingle();
  if(lookup.error)throw Error('summary');
  const row=lookup.data;if(!row)return null;
  const owner=(row.conversations as unknown as {assigned_to:string|null}).assigned_to??(row.opportunities as unknown as {owner_id:string|null}).owner_id;
  return owner===user?row:null;
 }
 async function enroll(org:string,row:any,actor:string,body:unknown,reply:import('fastify').FastifyReply){
  if(!row || row.mode!=='live' || row.state!=='completed' || row.revoked_at || row.requery_parent ||
     !row.banks.every((b:string)=>row.results.some((r:any)=>r.bank===b && r.status==='rejected')))
   return reply.code(409).send({error:'A ficha precisa ter recusa de crédito de todos os bancos.'});
  const plan=monthEndPlan(org,row.submitted_at,row.banks);
  if(!plan || plan.due<saoPauloDate())return reply.code(409).send({error:'Sem data disponível nas regras de reconsulta configuradas para estes bancos.'});
  const confirmed=z.object({authorized:z.literal(true),due:z.literal(plan.due)}).strict().safeParse(body);
  if(!confirmed.success)return reply.code(400).send({error:'Confirme a autorização do cliente para esta reconsulta e data.'});
  const application=open(row.application_encrypted);
  const result=await db().rpc('enroll_financing_requery',{p_org:org,p_case:row.id,p_actor:actor,p_due:plan.due,p_cpf_hash:hashCpf(application.customer.cpf)});
  if(result.error)throw Error('schedule');
  if(!result.data)return reply.code(409).send({error:'Confira o vínculo do CPF com uma única oportunidade aberta de financiamento e o histórico de reconsulta.'});
  return {scheduled:plan.due};
 }
 function requeryInfo(row:any){
  if(!row || row.mode!=='live' || row.revoked_at || row.requery_parent || row.state!=='completed' ||
   !row.banks.every((b:string)=>row.results.some((r:any)=>r.bank===b && r.status==='rejected')))return null;
  const due=monthEndPlan(row.organization_id,row.submitted_at,row.banks)?.due;
  if(row.requery_authorized_at)return due && row.requery_due===due && due>=saoPauloDate()?{due,authorized:true}:null;
  return due && due>=saoPauloDate()?{due,authorized:false}:null;
 }
 app.get<{Params:Params;Querystring:{after?:string}}>(prefix+'/month-end',async(req,reply)=>{
  if(req.query.after&&!uuid.safeParse(req.query.after).success)return reply.code(400).send({error:'Página inválida.'});
  const result=await db().rpc('list_financing_month_end',{p_org:req.params.organizationId,p_actor:req.user.id,p_manager:manager(req),
   p_after:req.query.after??null,p_limit:51});
  if(result.error)throw Error('month end list');
  const items=result.data.slice(0,50);
  return {items:items.map((row:any)=>{const app=open(row.application_encrypted);return {
   id:row.id,name:app.customer.name,vehicle:[app.vehicle.marca,app.vehicle.modelo,app.vehicle.ano].join(' '),
   banks:row.banks,info:requeryInfo(row),origin:row.ai_origin?'WhatsApp':'Manual'
  };}),after:result.data.length>50?items[49].id:null};
 });
 app.post<{Params:Params}>(prefix+'/cases/:caseId/month-end',async(req,reply)=>{
  const {organizationId,caseId}=req.params;
  let row=await owned(req);
  if(!row && uuid.safeParse(caseId).success){
   const link=await db().from('conversation_financing').select('conversation_id').eq('organization_id',organizationId)
    .eq('case_id',caseId).is('cancelled_at',null).maybeSingle();
   if(link.error)throw Error('link');
   if(link.data && (manager(req)||(await assignedConversationFinancing(organizationId,link.data.conversation_id,req.user.id))?.case_id===caseId)){
    const item=await db().from('manual_financing_cases').select('*').eq('organization_id',organizationId).eq('id',caseId).eq('ai_origin',true).single();
    if(item.error)throw Error('case');
    row=item.data;
   }
  }
  return enroll(organizationId,row,req.user.id,req.body,reply);
 });
 app.post<{Params:{organizationId:string;conversationId:string}}>(prefix+'/conversations/:conversationId/month-end',async(req,reply)=>{
  const {organizationId,conversationId}=req.params;
  const link=await assignedConversationFinancing(organizationId,conversationId,req.user.id);
  if(!link?.case_id||link.cancelled_at)return reply.code(404).send({error:'Ficha indisponível.'});
  const row=await db().from('manual_financing_cases').select('*').eq('organization_id',organizationId).eq('id',link.case_id).single();
  if(row.error)throw Error('lookup');
  return enroll(organizationId,row.data,req.user.id,req.body,reply);
 });
 app.post<{Params:{organizationId:string;conversationId:string}}>(prefix+'/conversations/:conversationId/cancel',async(req,reply)=>{
  const {organizationId,conversationId}=req.params;
  const row=await assignedConversationFinancing(organizationId,conversationId,req.user.id);
  if(!row)return reply.code(404).send({error:'Ficha indisponível.'});
  const result=await db().rpc('cancel_conversation_financing',{p_id:row.id,p_actor:req.user.id});
  if(result.error||!result.data)return reply.code(409).send({error:'Não foi possível encerrar a ficha.'});
  return {cancelled:true};
 });
 app.get<{Params:{organizationId:string;conversationId:string}}>(prefix+'/conversations/:conversationId',async(req)=>{
  const {organizationId,conversationId}=req.params;
  const row=await assignedConversationFinancing(organizationId,conversationId,req.user.id);
  if(!row)return {summary:null};
  const item=row.case_id?await db().from('manual_financing_cases').select('state,results,revoked_at,banks,submitted_at,mode,organization_id,requery_parent,requery_due,requery_authorized_at').eq('id',row.case_id).eq('organization_id',organizationId).eq('ai_origin',true).single():null;
  if(item?.error)throw Error('summary');
  const revoked=row.cancelled_at||item?.data?.revoked_at||(!row.case_id&&Date.parse(row.expires_at)<=Date.now());
  if(revoked)return {summary:null};
  const application=open(row.application_encrypted);
  return {summary:{requery:requeryInfo(item?.data),model:[application.vehicle.marca,application.vehicle.modelo].join(' '),down:application.downPayment,banks:row.banks,state:item?.data?.state??'awaiting_consent',results:item?.data?.results??[]}};
 });
 app.get<{Params:Params}>(prefix+'/cases',async(req)=>{
  let q=db().from('manual_financing_cases').select('*').not('seller_id','is',null).eq('organization_id',req.params.organizationId).order('created_at',{ascending:false}).limit(50);
  if(!manager(req))q=q.eq('seller_id',req.user.id);
  const r=await q;if(r.error)throw Error('history');return {cases:(r.data??[]).map(row=>({...publicCase(row,open(row.application_encrypted)),requery:requeryInfo(row),isRequery:!!row.requery_parent}))};
 });
 app.post<{Params:Params}>(prefix+'/cases',async(req,reply)=>{
  const key=uuid.safeParse(req.headers['idempotency-key']);if(!key.success)return reply.code(400).send({error:'Referência da ficha inválida.'});
  const s=await setting(req.params.organizationId);if(!s?.enabled)return reply.code(409).send({notPrepared:true,error:'Consultas desativadas. Solicite a configuração ao gestor.'});
  const parsed=(s.mode==='sandbox'?manualSandboxSchema:manualLiveSchema).safeParse(req.body);
  if(!parsed.success)return reply.code(400).send({error:'Confira os dados obrigatórios da ficha e a autorização.'});
  const input=parsed.data;
  if(!input.banks.every(b=>s.banks.includes(b)))return reply.code(400).send({error:'Selecione somente bancos configurados.'});
  // Fingerprint the original validated intent; stock snapshots need not be identical on a retry.
  const fingerprint=hashCpf(JSON.stringify({input,actor:req.user.id}));
  const existing=await db().from('manual_financing_cases').select('*').eq('organization_id',req.params.organizationId).eq('idempotency_key',key.data).maybeSingle();
  if(existing.error)throw Error('lookup');
  if(existing.data){if(existing.data.seller_id!==req.user.id||existing.data.fingerprint!==fingerprint)return reply.code(409).send({error:'Referência já utilizada. Confira o histórico.'});return publicCase(existing.data,open(existing.data.application_encrypted));}
  let application;
  // This limits the lifetime of the prepared case, not the legal duration of consent.
  const recordedAt=new Date();
  let expires=new Date(recordedAt.getTime()+86400000).toISOString();
  if('scenario' in input)application=sandboxApplication(input.scenario,input.banks);
  else{
   if('expiresAt' in input.consent){
    expires=input.consent.expiresAt;
    if(Date.parse(expires)<=recordedAt.getTime())return reply.code(400).send({error:'A autorização deve ter validade futura.'});
   }
   const vehicle=input.vehicle.source==='external'?input.vehicle:(await inventory(req.params.organizationId)).find(v=>v.id===('vehicleId' in input.vehicle?input.vehicle.vehicleId:0));
   if(!vehicle)return reply.code(409).send({notPrepared:true,error:'Veículo indisponível. Atualize o estoque ou informe um veículo avulso.'});
   const resolvedVehicle={...vehicle,...manualVehicleDetailsSchema.parse(input.vehicle),source:input.vehicle.source};
   const incompatibility=manualFinancingCompatibility(resolvedVehicle,input.banks);
   if(incompatibility)return reply.code(400).send({notPrepared:true,error:incompatibility});
   const consent='source' in input.consent
    ? {...input.consent,recordedAt:recordedAt.toISOString(),recordedBy:req.user.id,banks:input.banks}
    : input.consent;
   application={...input,consent,vehicle:resolvedVehicle};
  }
  const r=await db().from('manual_financing_cases').insert({organization_id:req.params.organizationId,seller_id:req.user.id,idempotency_key:key.data,fingerprint,config_revision:s.revision,account_hash:s.account_hash,mode:s.mode,banks:input.banks,application_encrypted:seal(application),credentials_encrypted:s.credentials_encrypted,consent_expires_at:expires}).select('*').single();
  // A simultaneous duplicate is recovered through history; never creates a provider request here.
  if(r.error)return reply.code(409).send({error:'Ficha não confirmada. Confira o histórico antes de preparar outra.'});
  return reply.code(201).send(publicCase(r.data,application));
 });
 app.post<{Params:Params}>(prefix+'/cases/:caseId/start',async(req,reply)=>{
  const row=await owned(req);if(!row)return reply.code(404).send({error:'Consulta não encontrada.'});
  if(row.state!=='prepared')return publicCase(row,open(row.application_encrypted));
  const application=open(row.application_encrypted);
  if(row.mode==='live'){
   const details=manualVehicleDetailsSchema.safeParse(application.vehicle);
   if(!details.success)return reply.code(409).send({error:'Ficha anterior à atualização de veículos ou com dados inválidos. Cancele esta ficha e prepare outra, selecionando novo ou usado e conferindo a placa.'});
   application.vehicle={...application.vehicle,...details.data};
   const incompatibility=manualFinancingCompatibility(application.vehicle,row.banks);
   if(incompatibility)return reply.code(409).send({error:incompatibility});
  }
  const credentials=open(row.credentials_encrypted);
  const client=new CredProManualClient(row.mode,credentials.key),payload=providerPayload(application,credentials,row.mode);
  const g=await db().rpc('manual_financing_gate',{p_org:row.organization_id,p_case:row.id,p_account:row.account_hash,p_action:'start'});
  if(g.error)throw Error('gate');if(!g.data)return reply.code(409).send({error:'Envio não iniciado: aguarde alguns segundos, confira a autorização e a configuração. Há limite de três consultas em andamento.'});
  try{
   const provider=await client.start(payload);
   const r=await db().rpc('manual_financing_register',{p_org:row.organization_id,p_case:row.id,p_provider:provider});
   if(r.error||!r.data)throw Error('persist');
  }catch(error){
   if(error instanceof CredProManualError&&/^not_created_(401|402|422|429)$/.test(error.code)){
    await db().rpc('manual_financing_rejected',{p_org:row.organization_id,p_case:row.id,p_code:error.code});
   }else await db().from('manual_financing_cases').update({state:'creation_unknown',error_code:'creation_unknown'}).eq('id',row.id).eq('organization_id',row.organization_id).eq('state','submitting');
  }
  const current=await owned(req);if(!current)throw Error('case');return publicCase(current,application);
 });
 app.post<{Params:Params}>(prefix+'/cases/:caseId/refresh',async(req,reply)=>{
  const row=await owned(req);if(!row)return reply.code(404).send({error:'Consulta não encontrada.'});
  if(row.state==='submitting'&&Date.parse(row.submitted_at)<Date.now()-20000){await db().from('manual_financing_cases').update({state:'creation_unknown',error_code:'creation_unknown'}).eq('id',row.id).eq('state','submitting');row.state='creation_unknown';}
  if(['processing','cancelled'].includes(row.state)&&row.provider_id&&!row.provider_finished_at){
   const g=await db().rpc('manual_financing_gate',{p_org:row.organization_id,p_case:row.id,p_account:row.account_hash,p_action:'poll'});
   if(g.error)throw Error('gate');
   if(g.data){try{
    const c=open(row.credentials_encrypted),result=await new CredProManualClient(row.mode,c.key).result(Number(row.provider_id),row.banks);
    const r=await db().rpc('manual_financing_finish',{p_org:row.organization_id,p_case:row.id,p_provider:row.provider_id,p_results:result.results,p_completed:result.state==='completed'});if(r.error)throw Error('persist');
   }catch{return reply.code(503).send({error:'Resultado indisponível. Atualizar novamente apenas busca a consulta existente; não cria outra.'});}}
  }
  const current=await owned(req);if(!current)throw Error('case');return publicCase(current,open(current.application_encrypted));
 });
 app.post<{Params:Params}>(prefix+'/cases/:caseId/cancel',async(req,reply)=>{
  const row=await owned(req);if(!row)return reply.code(404).send({error:'Consulta não encontrada.'});
  const r=await db().rpc('manual_financing_cancel',{p_org:row.organization_id,p_case:row.id});if(r.error)throw Error('cancel');return {cancelled:true};
 });
}
