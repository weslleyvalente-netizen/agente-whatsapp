-- REVERSÃO da migração 20261203120000 (PR #146). Só com autorização do dono e SÓ DEPOIS de:
--   1) as duas chaves (consult_consorcio, consult_liberacred) estarem desligadas, e
--   2) o código voltar à versão anterior (revert do merge do #146 implantado) ou o merge nunca ter acontecido.
-- Com o código novo no ar, apagar as tabelas quebra a tela Tabelas de preço (o atendimento da MarIAna não depende delas
-- com as chaves desligadas). APAGA as regras do consórcio e as tabelas Libera Cred enviadas: exportar antes se precisar.
-- Uma transação só: qualquer falha desfaz tudo.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Trava: recusa se alguma chave estiver ligada ou se o texto A (etapa A) ainda estiver no prompt publicado ou no rascunho.
-- Nesses casos, rodar antes o A2-reverter-consorcio.sql (ou o P2, se só o ensaio do Playground estiver no rascunho).
DO $trava$
BEGIN
  IF EXISTS (SELECT 1 FROM public.agents WHERE id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'
             AND (coalesce(tools_config->>'consult_consorcio', 'false') = 'true' OR coalesce(tools_config->>'consult_liberacred', 'false') = 'true'
                  OR strpos(system_prompt, 'CONSÓRCIO — USO DA FERRAMENTA') > 0)) THEN
    RAISE EXCEPTION 'Etapa A no ar ou chave ligada no agente publicado: rode o A2 antes. Nada foi alterado';
  END IF;
  IF EXISTS (SELECT 1 FROM public.agent_configs WHERE agent_id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'
             AND (coalesce(tools_config->>'consult_consorcio', 'false') = 'true' OR coalesce(tools_config->>'consult_liberacred', 'false') = 'true'
                  OR strpos(knowledge->>'precos_notas', 'CONSÓRCIO — USO DA FERRAMENTA') > 0)) THEN
    RAISE EXCEPTION 'Chave ou texto A no rascunho: rode o P2 (ou o A2) antes. Nada foi alterado';
  END IF;
END
$trava$;

DROP FUNCTION IF EXISTS public.record_consorcio_unmatched(uuid, text);
DROP FUNCTION IF EXISTS public.publish_liberacred_table(uuid, uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.create_liberacred_draft(uuid, text, date, text, text, jsonb, jsonb, uuid);
DROP FUNCTION IF EXISTS public.replace_liberacred_draft(uuid, uuid, text, date, text, jsonb, text[], jsonb);

DROP TABLE IF EXISTS public.liberacred_rows;
DROP TABLE IF EXISTS public.liberacred_tables;
DROP TABLE IF EXISTS public.consorcio_unmatched_queries;
DROP TABLE IF EXISTS public.price_table_settings;
DROP TABLE IF EXISTS public.consorcio_model_rules;

-- Constraint: volta à lista anterior só se nenhum custo de leitura de PDF foi registrado; se foi, fica a lista maior
-- (inofensiva: só aceita uma origem a mais) para não apagar histórico de custo.
DO $rev$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ai_usage_events WHERE source = 'liberacred_import') THEN
    ALTER TABLE public.ai_usage_events
      DROP CONSTRAINT IF EXISTS ai_usage_events_source_check,
      ADD CONSTRAINT ai_usage_events_source_check CHECK (source IN ('playground', 'trainer', 'image_description', 'import_suggestion', 'task_followup_suggestion', 'seller_message_suggestion'));
  ELSE
    RAISE NOTICE 'Há custos de leitura de PDF registrados: a constraint fica com liberacred_import.';
  END IF;
END
$rev$;

-- O bucket privado price-table-pdfs NÃO é apagado aqui: o Supabase não deixa apagar arquivos do Storage por SQL.
-- Vazio ou não, ele é inerte (privado, só a API acessa). Para removê-lo: painel Storage > price-table-pdfs > esvaziar e excluir.

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261203120000';

COMMIT;

-- Conferência (somente leitura), depois do COMMIT. Esperado: 0 tabelas, 0 funções, registro ausente.
select
  (select count(*) from (values ('consorcio_model_rules'),('price_table_settings'),('consorcio_unmatched_queries'),('liberacred_tables'),('liberacred_rows')) t(n)
     where to_regclass('public.' || n) is not null) as tabelas_restantes,
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace
     and proname in ('record_consorcio_unmatched','create_liberacred_draft','replace_liberacred_draft','publish_liberacred_table')) as funcoes_restantes,
  exists(select 1 from supabase_migrations.schema_migrations where version = '20261203120000') as registro_presente,
  (select pg_get_constraintdef(oid) from pg_constraint where conname = 'ai_usage_events_source_check') as constraint_atual;
