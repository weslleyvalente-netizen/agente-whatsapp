import { afterEach, beforeEach, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTestDb, seedOrg, uuid } from './harness.js';
let db: Awaited<ReturnType<typeof createTestDb>>;
let org: string, actor: string, contact: string, opp: string, conversation: string, request: string;
const q = async (sql: string, params: unknown[] = []) => (await db.query<any>(sql, params)).rows;
const act = (action = 'proposal_sent', id = request, user = actor, organization = org, at = '2099-11-30T11:00:00Z') => q('select record_sales_attendance_action($1,$2,$3,$4,$5,$6) as result', [organization, opp, user, id, action, at]);
beforeEach(async () => {
 db = await createTestDb([]);
 await db.exec(`
 CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid primary key);
 ALTER TABLE opportunities ADD COLUMN next_action text, ADD COLUMN next_action_due_date date, ADD COLUMN waiting_on text, ADD COLUMN waiting_on_until date, ADD COLUMN frozen_until date, ADD COLUMN last_progress_at timestamptz;
 ALTER TABLE messages ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}';
 ALTER TABLE conversations ADD COLUMN status text NOT NULL DEFAULT 'open', ADD COLUMN last_message_at timestamptz;
 ALTER TABLE handoff_events ADD COLUMN first_human_reply_at timestamptz;
 CREATE TABLE opportunity_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, opportunity_id uuid, event_type text, previous_value jsonb, new_value jsonb, evidence text NOT NULL, changed_by_type text, changed_by_id uuid);
 `);
 await db.exec(readFileSync(new URL('../../../../supabase/migrations/20261128152946_sales_attendance_pilot.sql', import.meta.url), 'utf8'));
 org = await seedOrg(db, { sales_attendance_pilot_enabled: true }); actor = await uuid(db); request = await uuid(db);
 await q('insert into auth.users values ($1)', [actor]);
 await q("insert into organization_members(organization_id,user_id) values($1,$2)", [org, actor]);
 contact = (await q('insert into wa_contacts(organization_id) values($1) returning id', [org]))[0].id;
 opp = (await q("insert into opportunities(organization_id,contact_id,owner_id,operation) values($1,$2,$3,'contemplated_letter') returning id", [org, contact, actor]))[0].id;
 conversation = (await q('insert into conversations(organization_id,contact_id) values($1,$2) returning id', [org, contact]))[0].id;
});
afterEach(async () => { await db?.close(); });
it('conclusão exige resultado, agenda espera sem avançar e não duplica no retry',async()=>{
 await db.exec(readFileSync(new URL('../../../../supabase/migrations/20261201122729_complete_sales_attendance.sql',import.meta.url),'utf8'));
 const complete=(result:string|null,id=request)=>q('select complete_sales_attendance($1,$2,$3,$4,$5,$6)',[org,opp,actor,id,result,'2099-11-30T11:00:00Z']);
 await expect(complete(null)).rejects.toThrow();
 await complete('waiting_customer'); await complete('waiting_customer');
 expect((await q('select stage,waiting_on,next_action_due_date::text from opportunities where id=$1',[opp]))[0]).toMatchObject({stage:'interest_received',waiting_on:'customer',next_action_due_date:'2099-11-30'});
 expect((await q('select completion_result from sales_attendance_actions'))).toEqual([{completion_result:'waiting_customer'}]);
 await expect(complete('continue_later')).rejects.toThrow(/reutilizada/i);
 await complete('proposal_sent',await uuid(db));
 expect((await q('select stage from opportunities where id=$1',[opp]))[0].stage).toBe('proposal_sent');
});
it('conclusão mantém permissões e impede espera bancária em consórcio',async()=>{
 await db.exec(readFileSync(new URL('../../../../supabase/migrations/20261201122729_complete_sales_attendance.sql',import.meta.url),'utf8'));
 const other=await uuid(db);await q('insert into auth.users values($1)',[other]);await q('insert into organization_members(organization_id,user_id) values($1,$2)',[org,other]);
 await expect(q('select complete_sales_attendance($1,$2,$3,$4,$5,$6)',[org,opp,other,request,'continue_later','2099-11-30T11:00:00Z'])).rejects.toThrow(/responsável/i);
 await q("update opportunities set operation='consortium' where id=$1",[opp]);
 await expect(q('select complete_sales_attendance($1,$2,$3,$4,$5,$6)',[org,opp,actor,request,'waiting_bank','2099-11-30T11:00:00Z'])).rejects.toThrow(/banc/i);
 expect(await q('select * from sales_attendance_actions')).toHaveLength(0);
});
it('conclusão reverte tudo se o registro do resultado falhar e restringe a RPC ao backend',async()=>{
 await db.exec(readFileSync(new URL('../../../../supabase/migrations/20261201122729_complete_sales_attendance.sql',import.meta.url),'utf8'));
 expect((await q("select has_function_privilege('anon','complete_sales_attendance(uuid,uuid,uuid,uuid,text,timestamptz)','EXECUTE') as anon,has_column_privilege('service_role','sales_attendance_actions','completion_result','UPDATE') as backend"))[0]).toEqual({anon:false,backend:true});
 await db.exec("alter table opportunity_events add constraint reject_completion check (not new_value ? 'completion_result')");
 await expect(q('select complete_sales_attendance($1,$2,$3,$4,$5,$6)',[org,opp,actor,request,'waiting_customer','2099-11-30T11:00:00Z'])).rejects.toThrow();
 expect(await q('select * from sales_attendance_actions')).toHaveLength(0);
 expect((await q('select next_action_due_date from opportunities where id=$1',[opp]))[0].next_action_due_date).toBeNull();
});
it('proposta + retorno + auditoria são atômicos; retry não duplica nem altera o retorno', async () => {
 await act(); await act();
 expect((await q('select stage,next_action_due_date::text,waiting_on from opportunities where id=$1', [opp]))[0]).toMatchObject({ stage: 'proposal_sent', next_action_due_date: '2099-11-30', waiting_on: 'customer' });
 expect((await q('select count(*)::int as n from sales_attendance_actions'))[0].n).toBe(1);
 expect((await q("select count(*)::int as n from opportunity_events where event_type='stage_changed'"))[0].n).toBe(1);
 expect((await q("select count(*)::int as n from opportunity_events where event_type='next_action_updated'"))[0].n).toBe(1);
 await expect(act('proposal_sent', request, actor, org, '2099-12-01T11:00:00Z')).rejects.toThrow(/reutilizada/i);
});
it('falha em evento reverte etapa, log e retorno', async () => {
 await db.exec("alter table opportunity_events add constraint fail_event check (event_type <> 'next_action_updated')");
 await expect(act()).rejects.toThrow();
 expect((await q('select stage,next_action_due_date from opportunities where id=$1', [opp]))[0]).toMatchObject({ stage: 'interest_received', next_action_due_date: null });
 expect(await q('select * from sales_attendance_actions')).toHaveLength(0);
});
it('recusa outro vendedor, outra organização e flag desligada no banco', async () => {
 const other = await uuid(db); await q('insert into auth.users values($1)', [other]);
 await q('insert into organization_members(organization_id,user_id) values($1,$2)', [org, other]);
 await expect(act('proposal_sent', request, other)).rejects.toThrow(/responsável/i);
 await expect(act('proposal_sent', request, actor, await seedOrg(db))).rejects.toThrow();
 await q("update organizations set settings='{}' where id=$1", [org]);
 await expect(act()).rejects.toThrow(/desligada/i);
});
it('não regride análise nem marca venda; não atua em outro produto ou fechado', async () => {
 await q("update opportunities set stage='analysis_transfer' where id=$1", [opp]);
 await act(); expect((await q('select stage,status from opportunities where id=$1', [opp]))[0]).toMatchObject({ stage: 'analysis_transfer', status: 'open' });
 await q("update opportunities set operation='vehicle_sale' where id=$1", [opp]);
 await expect(act('analysis_transfer', await uuid(db))).rejects.toThrow(/funil/i);
 await q("update opportunities set operation='contemplated_letter',status='won' where id=$1", [opp]);
 await expect(act('compatible_letter_search', await uuid(db))).rejects.toThrow(/aberto/i);
});
it('retorno manual mantém congelamento; não permite prazo passado ou ação inválida', async () => {
 await q("update opportunities set frozen_until='2099-12-20' where id=$1", [opp]);
 await act('schedule');
 expect((await q('select frozen_until::text from opportunities where id=$1', [opp]))[0].frozen_until).toBe('2099-12-20');
 await expect(act('schedule', await uuid(db), actor, org, '2020-01-01T11:00:00Z')).rejects.toThrow(/futuro/i);
 await expect(act('won', await uuid(db))).rejects.toThrow(/ação/i);
});
it('mensagem enfileirada/falha não apaga pergunta; só envio confirmado conta', async () => {
 await q("insert into messages(organization_id,conversation_id,role,content,created_at) values($1,$2,'contact','Qual a entrada?', '2026-11-20T12:00:00Z'),($1,$2,'human_agent','Resposta', '2026-11-20T12:01:00Z')", [org, conversation]);
 const state = async () => (await q('select * from sales_attendance_message_state($1,$2::uuid[])', [org, [contact]]))[0];
 expect((await state()).unanswered_contents).toEqual(['Qual a entrada?']);
 await q("update messages set evolution_message_id='sent',metadata='{\"send_failed_at\":\"2026-11-20\"}' where role='human_agent'");
 expect((await state()).unanswered_contents).toEqual(['Qual a entrada?']);
 await q("update messages set metadata='{}' where role='human_agent'");
 expect((await state()).waiting_since).toBeNull();
 expect((await q('select * from sales_attendance_message_state($1,$2::uuid[])', [await seedOrg(db), [contact]]))).toEqual([]);
});
it.each([['vehicle_sale','proposal_sent'],['consortium','simulation_sent'],['financing','bank_analysis'],['libera_cred','plan_term_presented'],['contemplated_letter','proposal_sent']])('ação de %s avança e programa retorno',async(operation,action)=>{
 await q('update opportunities set operation=$2 where id=$1',[opp,operation]);
 await act(action);
 expect((await q('select stage,next_action_due_date::text from opportunities where id=$1',[opp]))[0]).toEqual({stage:action,next_action_due_date:'2099-11-30'});
});
it('limitar texto não apaga pergunta atrás de vinte mensagens de cortesia',async()=>{
 await q("insert into messages(organization_id,conversation_id,role,content,created_at,evolution_message_id) values($1,$2,'human_agent','Oi','2026-11-20T11:00:00Z','sent'),($1,$2,'contact','Qual a entrada?','2026-11-20T12:00:00Z',null)",[org,conversation]);
 await q("insert into messages(organization_id,conversation_id,role,content,created_at) select $1,$2,'contact','Obrigado','2026-11-20T12:01:00Z'::timestamptz+make_interval(mins=>n) from generate_series(1,20)n",[org,conversation]);
 const state=(await q('select * from sales_attendance_message_state($1,$2::uuid[])',[org,[contact]]))[0];
 expect(state.unanswered_truncated).toBe(true);expect(state.unanswered_contents).toHaveLength(20);
});
it('novo resultado bancário humano pode aprovar após reprovação; análise espera pelo banco',async()=>{
 await q("update opportunities set operation='financing',stage='financing_rejected' where id=$1",[opp]);
 await act('conditions_approved_negotiation');
 expect((await q('select stage from opportunities where id=$1',[opp]))[0].stage).toBe('conditions_approved_negotiation');
 await act('bank_analysis',await uuid(db));
 expect((await q('select stage,waiting_on,next_action from opportunities where id=$1',[opp]))[0]).toMatchObject({stage:'bank_analysis',waiting_on:'bank_or_admin',next_action:'Aguardar resultado da análise bancária'});
});
it('RPCs e histórico não são expostos a usuários anônimos', async () => {
 const [p] = await q("select has_function_privilege('anon','record_sales_attendance_action(uuid,uuid,uuid,uuid,text,timestamptz)','EXECUTE') as execute,has_table_privilege('authenticated','sales_attendance_actions','SELECT') as read");
 expect(p).toEqual({ execute: false, read: false });
});
it('encaminhamento da varredura de silêncio também é primeiro atendimento pendente',async()=>{
 await q("insert into handoff_events(organization_id,conversation_id,trigger_type) values($1,$2,'sistema_sem_resposta')",[org,conversation]);
 const state=(await q('select * from sales_attendance_message_state($1,$2::uuid[])',[org,[contact]]))[0];
 expect(state.had_human_reply).toBe(false);expect(state.pending_handoff_at).not.toBeNull();
});
it('preserva contexto terminal para não transformar recusa encerrada em novo follow-up',async()=>{
 await q("update conversations set status='resolved' where id=$1",[conversation]);
 await q("insert into messages(organization_id,conversation_id,role,content) values($1,$2,'contact','Não tenho interesse')",[org,conversation]);
 const state=(await q('select * from sales_attendance_message_state($1,$2::uuid[])',[org,[contact]]))[0];
 expect(state).toMatchObject({conversation_status:'resolved',latest_customer_content:'Não tenho interesse'});
});
