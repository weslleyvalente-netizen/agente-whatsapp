import {randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import multipart from '@fastify/multipart';
import {z} from 'zod';
import {consorcioRuleInputSchema,priceTableSettingsSchema,isColetaStale,liberaCredDraftUpdateSchema,checkLiberaCredDraft,liberaCredValidityCheck,DEFAULT_LIBERA_CRED_RESUMPTION_CONFIG} from '@aula-agente/shared';
import {listLiberaCredTables,getPublishedLiberaCredTables,getLiberaCredTable,createLiberaCredDraft,replaceLiberaCredDraft,publishLiberaCredTable,archiveLiberaCredTable,getAdminClient,listConsorcioRules,insertConsorcioRule,updateConsorcioRule,deleteConsorcioRule,getPriceTableSettings,upsertPriceTableSettings,listUnmatchedConsorcioQueries,getOrganizationById} from '@aula-agente/database';
import {getColetaSnapshot,resolveConsorcioQuote} from '@aula-agente/agent-runtime';
import {authMiddleware} from '../../middleware/auth.js';
import {isManager} from '../../lib/lead-visibility.js';
import {extractLiberaCredFromPdf,NO_ANTHROPIC_AGENT_ERROR} from '../../services/liberacred-import.service.js';
const uuid=z.string().uuid();
type Params={organizationId:string;ruleId?:string;tableId?:string};
const BUCKET='price-table-pdfs';
const MAX_PDF=20*1024*1024;
const prefix='/organizations/:organizationId/price-tables';
const previewSchema=z.object({modelo:z.string().min(1).optional(),produto:z.string().min(1).optional(),credito_desejado:z.number().positive().optional(),prazo:z.number().int().positive().optional()})
 .refine(v=>v.modelo!==undefined||v.credito_desejado!==undefined);
const code=(e:unknown)=>(e as {code?:string}|null)?.code;

export default async function priceTablesRoutes(app:FastifyInstance){
 app.addHook('onRequest',async(_req,reply)=>{reply.header('Cache-Control','no-store');});
 app.addHook('preHandler',authMiddleware);
 app.addHook('preHandler',async(req,reply)=>{
  const org=(req.params as Params).organizationId;
  if(!uuid.safeParse(org).success||!req.user.memberships.some(m=>m.organization_id===org&&isManager(m.role)))return reply.code(403).send({error:'Acesso restrito.'});
 });
 // Never log request bodies from this plugin.
 app.setErrorHandler((error,req,reply)=>{
  const status=(error as {statusCode?:number}).statusCode;
  if(typeof status==='number'&&status>=400&&status<500){
   const onImport=(req.routeOptions?.url??'').endsWith('/liberacred/import');
   const msg=status===413?'Arquivo maior que 20 MB':(status===406||status===415||onImport)?'Envie um arquivo PDF':'Requisição inválida';
   return reply.code(status).send({error:msg});
  }
  // Registra só a mensagem e o código do erro (nunca o corpo da requisição).
  req.log.error({err:(error as {message?:string})?.message,code:(error as {code?:string})?.code},'price-tables: erro interno');
  return reply.code(503).send({error:'Serviço indisponível. Tente novamente em instantes.'});
 });
 app.register(multipart,{limits:{fileSize:MAX_PDF,files:1,fields:2,parts:3}});
 const db=()=>getAdminClient();
 const user=(req:FastifyRequest)=>req.user.id;

 app.get<{Params:Params}>(prefix+'/consorcio',async(req)=>{
  const org=req.params.organizationId;
  const snapshot=await getColetaSnapshot();
  const [settings,rules,unmatched]=await Promise.all([getPriceTableSettings(db(),org),listConsorcioRules(db(),org),listUnmatchedConsorcioQueries(db(),org,20)]);
  const rows=snapshot?.rows??[];
  const sites=new Set(rows.map(r=>r.bem));
  const seen=new Map<string,{produto:string;bem:string;valor_credito:number;top:boolean}>();
  for(const r of rows){const k=r.produto+'|'+r.bem;if(!seen.has(k))seen.set(k,{produto:r.produto,bem:r.bem,valor_credito:r.valor_credito,top:/TOP/.test(r.bem)});}
  const bens=[...seen.values()].sort((a,b)=>a.produto.localeCompare(b.produto)||a.valor_credito-b.valor_credito);
  return {
   coleta:snapshot?{coletado_em:snapshot.coletadoEm,last_success_at:snapshot.lastSuccessAt,stale:isColetaStale(snapshot.lastSuccessAt,new Date().toISOString(),settings.consorcio_max_age_hours)}:null,
   settings,rules:rules.map(r=>({...r,bem_no_site:sites.has(r.site_bem)})),unmatched,bens,
  };
 });

 async function writeRule(req:FastifyRequest<{Params:Params}>,reply:any,mode:'create'|'update'){
  const parsed=consorcioRuleInputSchema.safeParse(req.body);
  if(!parsed.success)return reply.code(400).send({error:'Confira os dados da regra.'});
  if(mode==='update'&&!uuid.safeParse(req.params.ruleId).success)return reply.code(404).send({error:'Regra não encontrada'});
  // Desativar a regra ou mexer só em nome/apelidos não depende do site: dá para corrigir com o site fora do ar.
  let needsSite=true;
  if(mode==='update'){
   const current=(await listConsorcioRules(db(),req.params.organizationId)).find(r=>r.id===req.params.ruleId);
   if(!current)return reply.code(404).send({error:'Regra não encontrada'});
   needsSite=parsed.data.ativo&&parsed.data.site_bem!==current.site_bem;
  }
  if(needsSite){
   const snapshot=await getColetaSnapshot();
   if(!snapshot)return reply.code(503).send({error:'Site de grupos indisponível; tente de novo em instantes'});
   if(!snapshot.rows.some(r=>r.bem===parsed.data.site_bem))return reply.code(400).send({error:'Bem não encontrado no site de grupos'});
  }
  try{
   if(mode==='create')return reply.code(201).send(await insertConsorcioRule(db(),req.params.organizationId,parsed.data,user(req)));
   return await updateConsorcioRule(db(),req.params.organizationId,req.params.ruleId!,parsed.data,user(req));
  }catch(e){
   if(code(e)==='23505')return reply.code(409).send({error:'Já existe uma regra com esse nome'});
   if(code(e)==='PGRST116')return reply.code(404).send({error:'Regra não encontrada'});
   throw e;
  }
 }
 app.post<{Params:Params}>(prefix+'/consorcio/rules',(req,reply)=>writeRule(req,reply,'create'));
 app.patch<{Params:Params}>(prefix+'/consorcio/rules/:ruleId',(req,reply)=>writeRule(req,reply,'update'));
 app.delete<{Params:Params}>(prefix+'/consorcio/rules/:ruleId',async(req,reply)=>{
  if(!uuid.safeParse(req.params.ruleId).success)return reply.code(404).send({error:'Regra não encontrada'});
  await deleteConsorcioRule(db(),req.params.organizationId,req.params.ruleId!);
  return reply.code(204).send();
 });
 app.put<{Params:Params}>(prefix+'/settings',async(req,reply)=>{
  const parsed=priceTableSettingsSchema.safeParse(req.body);
  if(!parsed.success)return reply.code(400).send({error:parsed.error.issues.find(i=>i.code==='custom')?.message??'Confira as configurações informadas.'});
  return upsertPriceTableSettings(db(),req.params.organizationId,parsed.data,user(req));
 });
 app.post<{Params:Params}>(prefix+'/consorcio/preview',async(req,reply)=>{
  const parsed=previewSchema.safeParse(req.body);
  if(!parsed.success)return reply.code(400).send({error:'Informe o modelo ou o crédito desejado.'});
  return resolveConsorcioQuote(db(),req.params.organizationId,parsed.data,{recordUnmatched:false});
 });

 // ---- Libera Cred ----
 const lc=prefix+'/liberacred';
 const draftBody=z.object({programa:z.string().trim().min(1).max(120)});
 const dbMessage=(e:unknown)=>code(e)==='P0001'?String((e as {message?:string}).message??''):null;
 async function previousFor(org:string,programa:string,exceptId?:string){
  const t=(await getPublishedLiberaCredTables(db(),org)).find(x=>x.programa===programa&&x.id!==exceptId&&x.vigente_em);
  return t?{vigente_em:t.vigente_em as string,rows:t.rows}:null;
 }
 const tableId=(req:FastifyRequest<{Params:Params}>)=>uuid.safeParse(req.params.tableId).success?req.params.tableId!:null;

 // Limite de validade (dias contados do envio da tabela ao CRM) que a MarIAna usa; a tela mostra até quando cada tabela vale.
 async function liberaCredMaxAgeDays(org:string){
  try{const v=(await getOrganizationById(db(),org))?.settings?.libera_cred_table_max_age_days;if(typeof v==='number'&&Number.isFinite(v)&&v>0)return v;}catch{/* usa o padrão */}
  return DEFAULT_LIBERA_CRED_RESUMPTION_CONFIG.table_max_age_days;
 }
 app.get<{Params:Params}>(lc,async(req)=>{
  const [tables,max_age_days]=await Promise.all([listLiberaCredTables(db(),req.params.organizationId),liberaCredMaxAgeDays(req.params.organizationId)]);
  return {tables,max_age_days};
 });

 app.post<{Params:Params}>(lc+'/import',async(req,reply)=>{
  const org=req.params.organizationId;
  const file=await req.file();
  if(!file||file.fieldname!=='file'||file.mimetype!=='application/pdf'){file?.file.resume();return reply.code(400).send({error:'Envie um arquivo PDF'});}
  const pdf=await file.toBuffer();
  if(pdf.subarray(0,4).toString('latin1')!=='%PDF')return reply.code(400).send({error:'Envie um arquivo PDF'});
  const path=`${org}/${randomUUID()}.pdf`;
  const bucket=db().storage.from(BUCKET);
  const up=await bucket.upload(path,pdf,{contentType:'application/pdf',upsert:false});
  if(up.error)throw up.error;
  const cleanup=()=>bucket.remove([path]).catch(()=>undefined);
  let result;
  try{result=await extractLiberaCredFromPdf({pdf,organizationId:org});}
  catch(e){
   await cleanup();
   if((e as Error)?.message===NO_ANTHROPIC_AGENT_ERROR)return reply.code(409).send({error:NO_ANTHROPIC_AGENT_ERROR});
   req.log.warn({err:(e as Error)?.message},'liberacred pdf extraction failed');
   return reply.code(502).send({error:'Não consegui ler o PDF; tente de novo ou crie a tabela à mão'});
  }
  try{
   const {extraction,flags}=result;
   const table=await createLiberaCredDraft(db(),org,{programa:extraction.programa,vigente_em:extraction.vigente_em,conditions_text:extraction.conditions_text,rows:extraction.rows,source_pdf_path:path,extraction_flags:flags},user(req));
   return reply.code(201).send(table);
  }catch(e){await cleanup();throw e;}
 });

 app.post<{Params:Params}>(lc+'/drafts',async(req,reply)=>{
  const parsed=draftBody.safeParse(req.body);
  if(!parsed.success)return reply.code(400).send({error:'Informe o nome do programa.'});
  const table=await createLiberaCredDraft(db(),req.params.organizationId,{programa:parsed.data.programa,vigente_em:null,conditions_text:'',rows:[],source_pdf_path:null,extraction_flags:[]},user(req));
  return reply.code(201).send(table);
 });

 app.put<{Params:Params}>(lc+'/drafts/:tableId',async(req,reply)=>{
  const org=req.params.organizationId,id=tableId(req);
  const parsed=liberaCredDraftUpdateSchema.safeParse(req.body);
  if(!parsed.success)return reply.code(400).send({error:'Confira os dados da tabela.'});
  const current=id?await getLiberaCredTable(db(),org,id):null;
  if(!current)return reply.code(404).send({error:'Tabela não encontrada'});
  if(current.status!=='draft')return reply.code(409).send({error:'Só é possível editar rascunhos'});
  const settings=await getPriceTableSettings(db(),org);
  const flags=checkLiberaCredDraft(parsed.data,await previousFor(org,parsed.data.programa,id!),settings.liberacred_change_alert_pct);
  try{return await replaceLiberaCredDraft(db(),org,id!,{...parsed.data,extraction_flags:flags});}
  catch(e){const m=dbMessage(e);if(m)return reply.code(409).send({error:m});throw e;}
 });

 // Nome de quem confirmou a validade, gravado junto da confirmação (o histórico não depende de consultar o usuário depois).
 async function nomeDoUsuario(userId:string){
  try{const u=(await db().auth.admin.getUserById(userId)).data?.user;const n=u?.user_metadata?.full_name??u?.user_metadata?.name??u?.email?.split('@')[0];if(n)return String(n);}catch{/* usa o rótulo genérico */}
  return 'Gestor';
 }
 const publishBody=z.object({confirmar_validade:z.boolean().optional()});

 app.post<{Params:Params}>(lc+'/drafts/:tableId/publish',async(req,reply)=>{
  const org=req.params.organizationId,id=tableId(req);
  const body=publishBody.safeParse(req.body??{});
  if(!body.success)return reply.code(400).send({error:'Pedido inválido'});
  const current=id?await getLiberaCredTable(db(),org,id):null;
  if(!current)return reply.code(404).send({error:'Tabela não encontrada'});
  if(current.status!=='draft')return reply.code(409).send({error:'Tabela não está em rascunho'});
  const settings=await getPriceTableSettings(db(),org);
  const flags=checkLiberaCredDraft(current,await previousFor(org,current.programa,current.id),settings.liberacred_change_alert_pct);
  const ack=new Set(current.acknowledged_flags);
  if(flags.some(f=>f.level==='erro'||!ack.has(f.id)))return reply.code(409).send({error:'Há alertas sem confirmação',flags});
  // Vigência antiga ou reenvio da mesma vigência: só publica com a confirmação explícita do gestor neste ato (validade não renova em silêncio).
  const [todas,maxAge]=await Promise.all([listLiberaCredTables(db(),org),liberaCredMaxAgeDays(org)]);
  const validade=liberaCredValidityCheck(current,todas,maxAge);
  let confirmacao=null;
  if(validade.motivos.length>0){
   if(body.data.confirmar_validade!==true)return reply.code(409).send({error:'Confirme que esta ainda é a tabela oficial do banco antes de publicar.',validade});
   confirmacao={...validade,confirmado_por_nome:await nomeDoUsuario(user(req))};
  }
  try{return await publishLiberaCredTable(db(),org,id!,user(req),confirmacao);}
  catch(e){const m=dbMessage(e);if(m)return reply.code(409).send({error:m});throw e;}
 });

 // Arquiva a tabela vigente: a MarIAna para de cotar por ela.
 app.post<{Params:Params}>(lc+'/:tableId/archive',async(req,reply)=>{
  const org=req.params.organizationId,id=tableId(req);
  const current=id?await getLiberaCredTable(db(),org,id):null;
  if(!current)return reply.code(404).send({error:'Tabela não encontrada'});
  if(current.status!=='published')return reply.code(409).send({error:'Só tabelas vigentes podem ser arquivadas'});
  const archived=await archiveLiberaCredTable(db(),org,id!);
  if(!archived)return reply.code(409).send({error:'Só tabelas vigentes podem ser arquivadas'});
  return archived;
 });

 app.get<{Params:Params}>(lc+'/:tableId/pdf',async(req,reply)=>{
  const id=tableId(req);
  const t=id?await getLiberaCredTable(db(),req.params.organizationId,id):null;
  if(!t?.source_pdf_path)return reply.code(404).send({error:'PDF não encontrado'});
  const {data,error}=await db().storage.from(BUCKET).createSignedUrl(t.source_pdf_path,600);
  if(error||!data?.signedUrl)return reply.code(404).send({error:'PDF não encontrado'});
  return {url:data.signedUrl};
 });
}
