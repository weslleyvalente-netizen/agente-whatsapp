import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {consorcioRuleInputSchema,priceTableSettingsSchema,isColetaStale} from '@aula-agente/shared';
import {getAdminClient,listConsorcioRules,insertConsorcioRule,updateConsorcioRule,deleteConsorcioRule,getPriceTableSettings,upsertPriceTableSettings,listUnmatchedConsorcioQueries} from '@aula-agente/database';
import {getColetaSnapshot,resolveConsorcioQuote} from '@aula-agente/agent-runtime';
import {authMiddleware} from '../../middleware/auth.js';
import {isManager} from '../../lib/lead-visibility.js';
const uuid=z.string().uuid();
type Params={organizationId:string;ruleId?:string};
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
 app.setErrorHandler((_error,_req,reply)=>reply.code(503).send({error:'Serviço indisponível. Tente novamente em instantes.'}));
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
  const snapshot=await getColetaSnapshot();
  if(!snapshot)return reply.code(503).send({error:'Site de grupos indisponível; tente de novo em instantes'});
  if(!snapshot.rows.some(r=>r.bem===parsed.data.site_bem))return reply.code(400).send({error:'Bem não encontrado no site de grupos'});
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
  if(!parsed.success)return reply.code(400).send({error:'Confira as configurações informadas.'});
  return upsertPriceTableSettings(db(),req.params.organizationId,parsed.data,user(req));
 });
 app.post<{Params:Params}>(prefix+'/consorcio/preview',async(req,reply)=>{
  const parsed=previewSchema.safeParse(req.body);
  if(!parsed.success)return reply.code(400).send({error:'Informe o modelo ou o crédito desejado.'});
  return resolveConsorcioQuote(db(),req.params.organizationId,parsed.data,{recordUnmatched:false});
 });
}
