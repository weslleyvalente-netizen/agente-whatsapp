-- VALIDAÇÃO da migração 20261203120000 (PR #146). SOMENTE LEITURA: rodar logo depois do script 1 (e de novo depois do deploy).
-- Esperado: todas as linhas com ok = true.
with t(nome) as (values ('consorcio_model_rules'),('price_table_settings'),('consorcio_unmatched_queries'),('liberacred_tables'),('liberacred_rows')),
     f(nome) as (values ('record_consorcio_unmatched'),('create_liberacred_draft'),('replace_liberacred_draft'),('publish_liberacred_table'))
select * from (values
 ('registro_no_historico',    exists(select 1 from supabase_migrations.schema_migrations where version = '20261203120000' and name = 'price_tables'), ''),
 ('registro_igual_ao_arquivo', (select md5(statements[1]) = '52341fdb631b4b88535053836e14d796' from supabase_migrations.schema_migrations where version = '20261203120000'),
                              'md5 do arquivo supabase/migrations/20261203120000_price_tables.sql'),
 ('5_tabelas',                (select count(*) = 5 from t where to_regclass('public.' || t.nome) is not null), ''),
 ('rls_ligada_nas_5',         (select count(*) = 5 from pg_class c join t on c.relname = t.nome where c.relnamespace = 'public'::regnamespace and c.relrowsecurity), ''),
 ('nenhuma_policy',           not exists(select 1 from pg_policies p join t on p.tablename = t.nome where p.schemaname = 'public'), 'só a service role (API) lê e grava'),
 ('4_funcoes_search_path',    (select count(*) = 4 from pg_proc p join f on p.proname = f.nome
                                where p.pronamespace = 'public'::regnamespace and p.proconfig @> array['search_path=""']), ''),
 ('funcoes_sem_anon_auth',    not exists(select 1 from pg_proc p join f on p.proname = f.nome where p.pronamespace = 'public'::regnamespace
                                and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))), ''),
 ('funcoes_com_service_role', not exists(select 1 from pg_proc p join f on p.proname = f.nome where p.pronamespace = 'public'::regnamespace
                                and not has_function_privilege('service_role', p.oid, 'EXECUTE')), ''),
 ('bucket_privado_pdf_20mb',  exists(select 1 from storage.buckets where id = 'price-table-pdfs' and not public and file_size_limit = 20971520
                                and allowed_mime_types = array['application/pdf']), ''),
 ('constraint_com_libera',    (select pg_get_constraintdef(oid) like '%liberacred_import%' and pg_get_constraintdef(oid) like '%seller_message_suggestion%'
                                from pg_constraint where conname = 'ai_usage_events_source_check'), 'mantém as 6 origens antigas e soma 1'),
 ('23_regras_semente',        (select count(*) = 23 from public.consorcio_model_rules where organization_id = 'cf01d00d-77f9-42bf-afd7-f22819f201c8'), ''),
 ('fz25_no_110_top',          exists(select 1 from public.consorcio_model_rules where organization_id = 'cf01d00d-77f9-42bf-afd7-f22819f201c8'
                                and label = 'FZ25 Fazer' and site_bem = 'FZ25 FAZER ABS - 110% TOP' and ativo), 'decisão do dono 03/12'),
 ('confirmacao_de_validade',  (select count(*) = 3 from information_schema.columns where table_schema = 'public' and table_name = 'liberacred_tables'
                                and column_name in ('validity_confirmed_by','validity_confirmed_at','validity_confirmation'))
                              and exists(select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'publish_liberacred_table' and pronargs = 4),
                              'quem, quando e o que foi confirmado ao publicar'),
 ('aviso_reduzida_percentual', (select column_default like '%{percentual_ate_contemplacao}%' from information_schema.columns
                                where table_schema = 'public' and table_name = 'price_table_settings' and column_name = 'reduced_quota_notice'), ''),
 ('nenhuma_tabela_libera',    (select count(*) = 0 from public.liberacred_tables), 'até o dono enviar a tabela'),
 ('chave_consorcio_desligada', (select coalesce(tools_config->>'consult_consorcio','false') <> 'true' from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), ''),
 ('chave_liberacred_desligada', (select coalesce(tools_config->>'consult_liberacred','false') <> 'true' from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), '')
) v(verificacao, ok, obs);
