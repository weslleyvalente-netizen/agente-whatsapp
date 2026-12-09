import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
const db=new PGlite(), org=randomUUID(),contact=randomUUID(),seller=randomUUID(),account='a'.repeat(64);
const q=async(sql:string,p:unknown[]=[]) => (await db.query<any>(sql,p)).rows;
const migration=(name:string)=>readFileSync(new URL('../../../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
let rev:string;
beforeAll(async()=>{
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create table organizations(id uuid primary key);
 create table conversations(id uuid primary key, organization_id uuid,contact_id uuid,status text default 'open',is_human_takeover boolean default false,assigned_to uuid);
 create table opportunities(id uuid primary key,created_at timestamptz default now(),organization_id uuid,contact_id uuid,operation text default 'financing',status text default 'open',stage text default 'qualification',owner_id uuid,next_action text, waiting_on text,last_progress_at timestamptz);
 create table conversation_qualifications(organization_id uuid,conversation_id uuid,opportunity_id uuid);
 create table messages(id uuid primary key default gen_random_uuid(),organization_id uuid,conversation_id uuid,role text,content text,media_type text,created_at timestamptz default clock_timestamp(),evolution_message_id text default 'delivered',metadata jsonb);
 create table opportunity_events(organization_id uuid,opportunity_id uuid,event_type text,previous_value jsonb,new_value jsonb,evidence text,changed_by_type text);
 insert into organizations values('${org}');`);
 await db.exec(migration('20261022124000_manual_financing'));
 await db.exec(migration('20261209120000_conversation_financing'));
 await db.exec(migration('20261209135344_natural_financing_reply'));
 rev=(await q("insert into manual_financing_settings(organization_id,mode,enabled,credentials_encrypted,account_hash,banks,updated_by) values($1,'live',true,'sealed',$2,array['BV','PAN'],$3) returning revision",[org,account,seller]))[0].revision;
},30000);
afterAll(()=>db.close());
async function fixture(){
 const conv=randomUUID(),opp=randomUUID();
 await q('insert into conversations(id,organization_id,contact_id) values($1,$2,$3)',[conv,org,contact]);
 await q('insert into opportunities(id,organization_id,contact_id) values($1,$2,$3)',[opp,org,contact]);
 await q('insert into conversation_qualifications values($1,$2,$3)',[org,conv,opp]);
 await q("select prepare_conversation_financing($1,$2,$3,$4,array['BV','PAN'],'Pergunta exata','cipher','hash')",[org,conv,opp,rev]);
 const id=(await q('select id from conversation_financing where opportunity_id=$1',[opp]))[0].id;
 let tick=0;
 const msg=(role:string,text:string)=>q("insert into messages(organization_id,conversation_id,role,content,created_at) values($1,$2,$3,$4,now()+$5*interval '1 second')",[org,conv,role,text,++tick]);
 const accept=async()=>(await q('select accept_conversation_financing($1) id',[id]))[0].id;
 const start=async()=>(await q('select start_conversation_financing($1) ok',[id]))[0].ok;
 return {conv,opp,id,msg,accept,start};
}
describe('single WhatsApp financing request',()=>{
 it('rejects bare documents, mismatched prompts and ambiguous replies',async()=>{
  const f=await fixture();await f.msg('contact','AUTORIZO');expect(await f.accept()).toBeNull();
  await f.msg('agent','Outra pergunta');await f.msg('contact','AUTORIZO');expect(await f.accept()).toBeNull();
  await f.msg('agent','Pergunta exata');await f.msg('contact','não autorizo');expect(await f.accept()).toBeNull();
 });
 it.each([['Pode enviar!',true],['Sim',true],['pode consultar?',false],['sim, mas só no BV',false],['não pode enviar',false],['entrada 4 mil',false]])('validates the entire contextual answer %s',async(reply,allowed)=>{
  const f=await fixture();const question='Posso enviar sua ficha aos bancos parceiros para análise de crédito da compra de Honda CG?';
  await q('update conversation_financing set question=$2 where id=$1',[f.id,question]);
  await f.msg('agent','Outro assunto?');await f.msg('contact',reply);expect(await f.accept()).toBeNull();
  await f.msg('agent',question);await f.msg('contact',reply);expect(Boolean(await f.accept())).toBe(allowed);
 });
 it.each([false,true])('rechecks the entire intake sequence before accepting (interrupted=%s)',async(interrupted)=>{
  const f=await fixture(), suffix='Se estiver de acordo, me envie seu CPF e sua data de nascimento.';
  await f.msg('agent','Pergunta exata '+suffix);await f.msg('contact','52998224725');await f.msg('contact','01/01/1990');
  const ids=(await q('select id from messages where conversation_id=$1 order by created_at,id',[f.conv])).map(row=>row.id);
  if(interrupted)await f.msg('contact','Espere');
  const acceptIntake=async()=>(await q('select accept_financing_intake($1,$2,$3,$4,$5,$6,$7) id',[org,f.conv,f.opp,'hash',ids[0],ids.slice(1),suffix]))[0].id;
  const result=await acceptIntake();expect(Boolean(result)).toBe(!interrupted);expect(await acceptIntake()).toBe(result);
 });
 it('honors the original instructions on already presented cases',async()=>{
  const f=await fixture();await f.msg('agent','Pergunta exata');await f.msg('contact','Sim');expect(await f.accept()).toBeNull();
 });
 it('records one case and calls the shared paid intent gate once',async()=>{
  const f=await fixture();await f.msg('agent','Pergunta exata');await f.msg('contact','Autorizo!');
  const id=await f.accept();expect(id).toBeTruthy();expect(await f.accept()).toBe(id);
  await q("update manual_financing_accounts set next_call_at='-infinity'");
  expect(await f.start()).toBe(true);expect(await f.start()).toBe(false);
  const r=await q('select prompt_id,accept_id from conversation_financing where id=$1',[f.id]);
  expect(r[0].prompt_id).toBeTruthy();expect(r[0].accept_id).toBeTruthy();
 });
 it('stops before a paid dispatch when the customer changes their answer',async()=>{
  const f=await fixture();await f.msg('agent','Pergunta exata');await f.msg('contact','AUTORIZO');await f.accept();
  await f.msg('contact','cancele');expect(await f.start()).toBe(false);
 });
 it.each([
  ['processing',['preapproved'],'conditions_approved_negotiation'],
  ['completed',['rejected','rejected'],'financing_rejected'],
  ['completed',['rejected','error'],'bank_analysis'],
  ['completed',['rejected'],'bank_analysis'],
  ['completed',['simulation','rejected'],'bank_analysis']
 ])('updates stage once for %s %j',async(state,statuses,stage)=>{
  const f=await fixture();await f.msg('agent','Pergunta exata');await f.msg('contact','AUTORIZO');
  const id=await f.accept();expect(id).toBeTruthy();const results=(statuses as string[]).map((status,i)=>({bank:['BV','PAN'][i],status}));
  for(let i=0;i<2;i++)await q('update manual_financing_cases set state=$2,results=$3::jsonb where id=$1',[id,state,JSON.stringify(results)]);
  expect((await q('select stage from opportunities where id=$1',[f.opp]))[0].stage).toBe(stage);
  expect(await q('select * from opportunity_events where opportunity_id=$1',[f.opp])).toHaveLength(1);
 });
 it('allows only the assigned seller to revoke and prevents subsequent dispatch',async()=>{
  const f=await fixture();await f.msg('agent','Pergunta exata');await f.msg('contact','AUTORIZO');await f.accept();
  await q('update conversations set assigned_to=$2 where id=$1',[f.conv,seller]);
  expect((await q('select cancel_conversation_financing($1,$2) ok',[f.id,randomUUID()]))[0].ok).toBe(false);
  expect((await q('select cancel_conversation_financing($1,$2) ok',[f.id,seller]))[0].ok).toBe(true);
  expect(await f.start()).toBe(false);
 });
 it('closing and reopening a deal does not revive its prior authorization',async()=>{
  const f=await fixture();await f.msg('agent','Pergunta exata');await f.msg('contact','AUTORIZO');await f.accept();
  await q("update opportunities set status='won' where id=$1",[f.opp]);await q("update opportunities set status='open' where id=$1",[f.opp]);
  expect(await f.start()).toBe(false);
 });
 it('keeps raw cases and automatic dispatch inaccessible to browser roles',async()=>{
  expect((await q("select has_function_privilege('authenticated','start_conversation_financing(uuid)','EXECUTE') ok, has_table_privilege('anon','conversation_financing','select') exposed"))[0]).toEqual({ok:false,exposed:false});
 });
});
