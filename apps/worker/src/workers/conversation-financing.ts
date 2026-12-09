import {Queue,Worker} from 'bullmq';
import {getRedisConnection} from '@aula-agente/queue';
import {CredProManualClient,CredProManualError,decryptCpf,getAdminClient,providerPayload,type SupabaseClient} from '@aula-agente/database';

export async function processConversationFinancing(db:SupabaseClient,id:string){
 const accepted=await db.rpc('accept_conversation_financing',{p_id:id});
 if(accepted.error)throw Error('accept');
 if(!accepted.data)return;
 const lookup=await db.from('manual_financing_cases').select('id,state,organization_id,provider_id,provider_finished_at,submitted_at,account_hash,credentials_encrypted,application_encrypted,banks')
  .eq('id',accepted.data).eq('ai_origin',true).eq('mode','live').single();
 if(lookup.error||!lookup.data)throw Error('case');
 const row=lookup.data, args={p_org:row.organization_id,p_case:row.id};
 const credentials=JSON.parse(decryptCpf(row.credentials_encrypted));
 const client=new CredProManualClient('live',credentials.key);
 if(row.state==='prepared'){
  const application=JSON.parse(decryptCpf(row.application_encrypted));
  const payload=providerPayload(application,credentials,'live');
  const gate=await db.rpc('start_conversation_financing',{p_id:id});
  if(gate.error)throw Error('gate');
  if(!gate.data)return;
  try{
   const provider=await client.start(payload);
   const stored=await db.rpc('manual_financing_register',{...args,p_provider:provider});
   if(stored.error||!stored.data)throw Error('register');
  }catch(error){
   if(error instanceof CredProManualError&&/^not_created_(401|402|422|429)$/.test(error.code)){
    const rejected=await db.rpc('manual_financing_rejected',{...args,p_code:error.code});
    if(rejected.error)throw Error('reject');
   }else{
    const unknown=await db.from('manual_financing_cases').update({state:'creation_unknown',error_code:'creation_unknown'}).eq('id',row.id).eq('state','submitting');
    if(unknown.error)throw Error('unknown');
   }
  }
  return;
 }
 if(row.state==='submitting'&&Date.parse(row.submitted_at)<Date.now()-60_000){
  await db.from('manual_financing_cases').update({state:'creation_unknown',error_code:'creation_unknown'}).eq('id',row.id).eq('state','submitting');
 }
 if(!row.provider_id||row.provider_finished_at||!['processing','cancelled'].includes(row.state))return;
 const gate=await db.rpc('manual_financing_gate',{...args,p_account:row.account_hash,p_action:'poll'});
 if(gate.error)throw Error('gate');
 if(!gate.data)return;
 const result=await client.result(Number(row.provider_id),row.banks);
 const stored=await db.rpc('manual_financing_finish',{...args,p_provider:row.provider_id,p_results:result.results,p_completed:result.state==='completed'});
 if(stored.error)throw Error('poll');
}
export async function startConversationFinancingWorker(){
 const connection=getRedisConnection(),name='conversation-financing',queue=new Queue(name,{connection});
 const worker=new Worker(name,async()=>{
  const db=getAdminClient();
  for(let i=0;i<15;i++){
   const claim=await db.rpc('claim_conversation_financing');
   if(claim.error)throw Error('claim');
   if(!claim.data)break;
   await processConversationFinancing(db,claim.data);
  }
 },{connection,concurrency:1});
 worker.on('failed',()=>console.error('Falha na atualização interna de financiamento.'));
 await queue.upsertJobScheduler(name,{every:10_000},{name:'sync',opts:{removeOnComplete:true,removeOnFail:20}});
 return {async close(){await worker.close();await queue.close();}};
}
