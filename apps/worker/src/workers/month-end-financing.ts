import {createClient} from '@supabase/supabase-js';
import {Queue,Worker} from 'bullmq';
import {getRedisConnection} from '@aula-agente/queue';
import {automaticFinancingBanks} from '@aula-agente/shared';
import {CredProManualClient,CredProManualError,decryptCpf,getAdminClient,hashCpf,monthEndPlan,
 providerPayload,saoPauloDate,type SupabaseClient} from '@aula-agente/database';

const columns='id,organization_id,state,submitted_at,account_hash,banks,application_encrypted,credentials_encrypted,provider_id,requery_opportunity';

async function startEligible(db:SupabaseClient,root:any,today:string){
 const org=root.organization_id,plan=monthEndPlan(org,root.submitted_at,root.banks);
 if(!plan||plan.due!==today)return;
 const application=JSON.parse(decryptCpf(root.application_encrypted));
 if(application.vehicle.source==='stock'){
  const v=application.vehicle,url=process.env.CATALOG_SUPABASE_URL,key=process.env.CATALOG_SUPABASE_ANON_KEY;
  if(!url||!key||org!==process.env.CATALOG_ORGANIZATION_ID)return;
  const catalog=createClient(url,key,{auth:{persistSession:false}});
  let selection=catalog.from('vehicles').select('id').eq('status','available').eq('tipo',v.tipo)
   .eq('marca',v.marca).eq('modelo',v.modelo).eq('ano',v.ano).eq('preco',v.preco);
  if(v.id)selection=selection.eq('id',v.id);
  const matches=await selection.limit(2);
  if(matches.error||matches.data?.length!==1)return;
 }
 const settings=await db.from('manual_financing_settings').select('revision,banks,credentials_encrypted')
  .eq('organization_id',org).eq('account_hash',root.account_hash).eq('mode','live').eq('enabled',true).maybeSingle();
 if(settings.error)throw Error('settings');
 if(!settings.data)return;
 const credentials=JSON.parse(decryptCpf(settings.data.credentials_encrypted));
 const args={p_org:org,p_account:root.account_hash};
 const directoryGate=await db.rpc('manual_financing_gate',{...args,p_case:null,p_action:'test'});
 if(directoryGate.error)throw Error('directory gate');
 if(!directoryGate.data)return;
 const client=new CredProManualClient('live',credentials.key);
 const available=automaticFinancingBanks(settings.data.banks,await client.banks(),application.vehicle);
 if(!root.banks.every((bank:any)=>available.includes(bank)))return;
 const payload=providerPayload({...application,banks:root.banks},credentials,'live');
 // The directory and the paid submission share one account rate limiter.
 await new Promise(resolve=>setTimeout(resolve,3200));
 const claim=await db.rpc('claim_financing_requery',{p_org:org,p_case:root.id,p_today:today,p_banks:plan.banks,p_min_days:plan.minDays,p_revision:settings.data.revision,p_cpf_hash:hashCpf(application.customer.cpf)});
 if(claim.error)throw Error('claim');
 if(!claim.data)return;
 const caseArgs={p_org:org,p_case:claim.data};
 try{
  const provider=await client.start(payload);
  const persisted=await db.rpc('manual_financing_register',{...caseArgs,p_provider:provider});
  if(persisted.error||!persisted.data)throw Error('register');
 }catch(error){
  if(error instanceof CredProManualError && /^not_created_(401|402|422|429)$/.test(error.code)){
   const failed=await db.rpc('manual_financing_rejected',{...caseArgs,p_code:error.code});
   if(failed.error)throw Error('rejected');
  }else{
   const unknown=await db.from('manual_financing_cases').update({state:'creation_unknown',error_code:'creation_unknown'})
    .eq('organization_id',org).eq('id',claim.data).eq('state','submitting');
   if(unknown.error)throw Error('unknown');
  }
 }
}

async function reconcileMonthEnd(db:SupabaseClient){
 // A process lost after the paid intent must never create a second consultation.
 const unknown=await db.from('manual_financing_cases').update({state:'creation_unknown',error_code:'creation_unknown'})
  .not('requery_parent','is',null).eq('state','submitting').lt('submitted_at',new Date(Date.now()-60_000).toISOString());
 if(unknown.error)throw Error('recover');
 const pending=await db.from('manual_financing_cases').select(columns).not('requery_parent','is',null)
  .not('provider_id','is',null).is('provider_finished_at',null).in('state',['processing','cancelled'])
  .order('last_polled_at',{ascending:true,nullsFirst:true}).limit(100);
 if(pending.error)throw Error('poll list');
 for(const row of pending.data??[]){
  try{
   const args={p_org:row.organization_id,p_case:row.id};
   const gate=await db.rpc('manual_financing_gate',{...args,p_account:row.account_hash,p_action:'poll'});
   if(gate.error)throw Error('gate');
   if(!gate.data)continue;
   const credentials=JSON.parse(decryptCpf(row.credentials_encrypted));
   const result=await new CredProManualClient('live',credentials.key).result(Number(row.provider_id),row.banks);
   const finish=await db.rpc('manual_financing_finish',{...args,p_provider:row.provider_id,p_results:result.results,p_completed:result.state==='completed'});
   if(finish.error||!finish.data)throw Error('finish');
  }catch{console.error('Falha ao atualizar resultado de fechamento.');}
 }
}

export async function runMonthEndFinancing(db:SupabaseClient){
 await reconcileMonthEnd(db);
 const today=saoPauloDate();
 // Keyset pagination also advances past invalid and temporarily unavailable cases.
 let after:string|undefined;
 for(;;){
  let query=db.from('manual_financing_cases').select(columns).eq('requery_due',today).is('revoked_at',null).eq('state','completed').order('id').limit(100);
  if(after)query=query.gt('id',after);
  const rows=await query;
  if(rows.error)throw Error('schedule');
  for(const row of rows.data??[]){
   try{await startEligible(db,row,today);}catch{console.error('Falha ao verificar reconsulta de fechamento.');}
  }
  if(!rows.data||rows.data.length<100)break;
  after=rows.data[rows.data.length-1].id;
 }
}
export async function startMonthEndFinancingWorker(){
 const connection=getRedisConnection(),name='financing-month-end',queue=new Queue(name,{connection});
 const worker=new Worker(name,()=>runMonthEndFinancing(getAdminClient()),{connection,concurrency:1});
 worker.on('failed',()=>console.error('Falha na rotina de reconsulta de fechamento.'));
 await queue.upsertJobScheduler(name,{every:60000},{name:'sweep',opts:{removeOnComplete:true,removeOnFail:20}});
 return {async close(){await worker.close();await queue.close();}};
}
