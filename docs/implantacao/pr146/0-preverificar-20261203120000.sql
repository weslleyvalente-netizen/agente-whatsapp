-- PRÉ-VERIFICAÇÃO da migração 20261203120000 (PR #146). SOMENTE LEITURA: rodar no SQL Editor antes do script 1.
-- Esperado: todas as linhas com ok = true. Qualquer false = NÃO aplicar; parar e avisar.
select * from (values
 ('versao_ainda_nao_registrada', not exists(select 1 from supabase_migrations.schema_migrations where version = '20261203120000'), ''),
 ('organizacao_existe',          exists(select 1 from public.organizations where id = 'cf01d00d-77f9-42bf-afd7-f22819f201c8'), 'senão a semente de regras é ignorada'),
 ('agente_existe',               exists(select 1 from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), ''),
 ('tabelas_ainda_nao_existem',   to_regclass('public.consorcio_model_rules') is null and to_regclass('public.price_table_settings') is null
                                 and to_regclass('public.consorcio_unmatched_queries') is null and to_regclass('public.liberacred_tables') is null
                                 and to_regclass('public.liberacred_rows') is null, ''),
 ('funcoes_ainda_nao_existem',   not exists(select 1 from pg_proc where pronamespace = 'public'::regnamespace
                                   and proname in ('record_consorcio_unmatched','create_liberacred_draft','replace_liberacred_draft','publish_liberacred_table')), ''),
 ('bucket_ausente_ou_igual',     not exists(select 1 from storage.buckets where id = 'price-table-pdfs')
                                 or exists(select 1 from storage.buckets where id = 'price-table-pdfs' and not public and file_size_limit = 20971520
                                           and allowed_mime_types = array['application/pdf']),
                                 'pode existir se sobrou de uma reversão anterior (privado, 20 MB, só PDF)'),
 ('constraint_atual_existe',     exists(select 1 from pg_constraint where conname = 'ai_usage_events_source_check'), ''),
 ('nenhuma_origem_fora_da_lista', not exists(select 1 from public.ai_usage_events where source not in
                                   ('playground','trainer','image_description','import_suggestion','task_followup_suggestion','seller_message_suggestion','liberacred_import')),
                                 'senão o ADD CONSTRAINT falha'),
 ('chave_consorcio_desligada',   (select coalesce(tools_config->>'consult_consorcio','false') <> 'true' from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), ''),
 ('chave_liberacred_desligada',  (select coalesce(tools_config->>'consult_liberacred','false') <> 'true' from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), ''),
 ('sem_transacao_longa',         (select count(*) = 0 from pg_stat_activity where xact_start < now() - interval '1 minute' and pid <> pg_backend_pid() and state <> 'idle'),
                                 'senão o lock de 5 s pode abortar (é seguro: nada fica aplicado)')
) v(verificacao, ok, obs)
union all select 'informativo: linhas em ai_usage_events', true, (select count(*)::text from public.ai_usage_events)
union all select 'informativo: constraint atual', true, (select pg_get_constraintdef(oid) from pg_constraint where conname = 'ai_usage_events_source_check')
union all select 'informativo: ultima migracao registrada', true, (select max(version) from supabase_migrations.schema_migrations);
