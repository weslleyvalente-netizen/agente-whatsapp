-- APLICAÇÃO da migração 20261203120000 (PR #146). Conteúdo idêntico a supabase/migrations/20261203120000_price_tables.sql
-- (SHA-256 do arquivo: 685127f27b2f5d245e2cef7f6ce228efa3209c942a3d3ba61e6ac619ec371572; md5: 52341fdb631b4b88535053836e14d796).
-- Uma transação só: qualquer falha (lock_timeout de 5 s, versão já registrada, objeto em conflito) desfaz TUDO.
-- NÃO usar `supabase db push` (há migrações aplicadas pelo SQL Editor sem registro; ele tentaria reaplicá-las).
-- Rodar ANTES do merge do PR #146: o merge na main reimplanta api, web e worker automaticamente pelo EasyPanel.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Tabelas de preço editáveis no CRM: regras de modelo do consórcio (qual "bem" do site cotar para cada modelo que o cliente
-- cita), configurações, modelos pedidos sem regra, e tabelas Libera Cred (rascunho, publicada, arquivada) com suas linhas.
-- Só a service role (API) acessa: RLS ligada e nenhuma policy. Idempotente; nada é lido pelo agente até as ferramentas existirem.

-- Regras de modelo do consórcio: uma linha por modelo que a MarIAna pode cotar.
CREATE TABLE IF NOT EXISTS public.consorcio_model_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- Como o cliente fala (ex.: "CG 160 Titan (Honda)").
  label text NOT NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  -- String EXATA do campo bem no site (inclui TOP ou não).
  site_bem text NOT NULL,
  produto text NOT NULL,
  observacao text,
  ativo boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, label)
);
ALTER TABLE public.consorcio_model_rules ENABLE ROW LEVEL SECURITY;

-- Configurações (uma linha por organização; sem linha valem os padrões do código).
CREATE TABLE IF NOT EXISTS public.price_table_settings (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  consorcio_prazos jsonb NOT NULL DEFAULT '{"Motocicletas":[36,48,60,72,80]}'::jsonb,
  consorcio_max_age_hours int NOT NULL DEFAULT 36 CHECK (consorcio_max_age_hours BETWEEN 1 AND 168),
  reduced_quota_notice text NOT NULL DEFAULT 'Esta cota tem parcela reduzida até a contemplação. Até ser contemplado, o crédito considerado é de {credito_ate_contemplacao}, que corresponde a {percentual_ate_contemplacao} do crédito cheio de {credito_cheio}. Depois da contemplação vale o crédito cheio, e as condições dessa fase o consultor explica em detalhe.',
  liberacred_change_alert_pct numeric NOT NULL DEFAULT 15 CHECK (liberacred_change_alert_pct > 0),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.price_table_settings ENABLE ROW LEVEL SECURITY;

-- Modelos pedidos pelo cliente que não casaram com nenhuma regra. Só o texto normalizado e o contador; nada de cliente ou conversa.
CREATE TABLE IF NOT EXISTS public.consorcio_unmatched_queries (
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- Só o texto normalizado do modelo (limite de tamanho: nunca guarda frase de conversa).
  text text NOT NULL CHECK (char_length(text) <= 120),
  occurrences int NOT NULL DEFAULT 1,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, text)
);
ALTER TABLE public.consorcio_unmatched_queries ENABLE ROW LEVEL SECURITY;

-- Tabelas Libera Cred. Uma publicada por organização e programa; publicar arquiva a anterior do mesmo programa.
CREATE TABLE IF NOT EXISTS public.liberacred_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  programa text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  vigente_em date,
  -- Caminho no bucket privado price-table-pdfs.
  source_pdf_path text,
  conditions_text text NOT NULL DEFAULT '',
  extraction_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Ids dos alertas que o dono marcou como conferidos.
  acknowledged_flags text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at timestamptz,
  -- Confirmação explícita do gestor, ao publicar, de que a tabela ainda é a oficial do banco (exigida quando a vigência
  -- tem mais dias que o limite de validade ou quando já houve tabela do mesmo programa com a mesma vigência).
  -- validity_confirmation guarda o que foi confirmado: motivos, vigência, data de envio, validade e nome de quem confirmou.
  validity_confirmed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  validity_confirmed_at timestamptz,
  validity_confirmation jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS liberacred_tables_one_published
  ON public.liberacred_tables (organization_id, programa) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS liberacred_tables_org_created
  ON public.liberacred_tables (organization_id, created_at DESC);
ALTER TABLE public.liberacred_tables ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.liberacred_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid NOT NULL REFERENCES public.liberacred_tables(id) ON DELETE CASCADE,
  modelo text NOT NULL,
  valor_base numeric,
  entrada_pct numeric,
  -- O "valor acumulado" do folder.
  valor_entrada numeric,
  -- prazo -> parcela, ex.: {"12": 946.64, "18": 637.23}.
  parcelas jsonb NOT NULL DEFAULT '{}'::jsonb,
  ordem int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS liberacred_rows_table_ordem ON public.liberacred_rows (table_id, ordem);
ALTER TABLE public.liberacred_rows ENABLE ROW LEVEL SECURITY;

-- Conta mais uma vez que o modelo foi pedido sem regra (upsert que incrementa).
CREATE OR REPLACE FUNCTION public.record_consorcio_unmatched(p_org uuid, p_text text)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
  INSERT INTO public.consorcio_unmatched_queries (organization_id, text)
  VALUES (p_org, left(p_text, 120))
  ON CONFLICT (organization_id, text)
  DO UPDATE SET occurrences = public.consorcio_unmatched_queries.occurrences + 1, last_seen_at = now();
$$;

-- Cria o rascunho com as linhas numa única transação.
CREATE OR REPLACE FUNCTION public.create_liberacred_draft(
  p_org uuid, p_programa text, p_vigente_em date, p_conditions_text text, p_source_pdf_path text,
  p_extraction_flags jsonb, p_rows jsonb, p_user uuid)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.liberacred_tables (organization_id, programa, status, vigente_em, conditions_text, source_pdf_path, extraction_flags, created_by)
  VALUES (p_org, p_programa, 'draft', p_vigente_em, p_conditions_text, p_source_pdf_path, COALESCE(p_extraction_flags, '[]'::jsonb), p_user)
  RETURNING id INTO v_id;

  INSERT INTO public.liberacred_rows (table_id, modelo, valor_base, entrada_pct, valor_entrada, parcelas, ordem)
  SELECT v_id, r.value->>'modelo', (r.value->>'valor_base')::numeric, (r.value->>'entrada_pct')::numeric,
         (r.value->>'valor_entrada')::numeric, COALESCE(r.value->'parcelas', '{}'::jsonb), (r.ordinality - 1)::int
  FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) WITH ORDINALITY AS r(value, ordinality);

  RETURN v_id;
END;
$$;

-- Substitui cabeçalho e linhas de um rascunho numa única transação (a linha fica travada: publicação concorrente espera).
CREATE OR REPLACE FUNCTION public.replace_liberacred_draft(
  p_org uuid, p_table uuid, p_programa text, p_vigente_em date, p_conditions_text text,
  p_rows jsonb, p_acknowledged_flags text[], p_extraction_flags jsonb)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT id INTO v_id
  FROM public.liberacred_tables
  WHERE id = p_table AND organization_id = p_org AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tabela já publicada não pode ser editada';
  END IF;

  UPDATE public.liberacred_tables
  SET programa = p_programa, vigente_em = p_vigente_em, conditions_text = p_conditions_text,
      acknowledged_flags = COALESCE(p_acknowledged_flags, '{}'), extraction_flags = COALESCE(p_extraction_flags, '[]'::jsonb)
  WHERE id = p_table;

  DELETE FROM public.liberacred_rows WHERE table_id = p_table;

  INSERT INTO public.liberacred_rows (table_id, modelo, valor_base, entrada_pct, valor_entrada, parcelas, ordem)
  SELECT p_table, r.value->>'modelo', (r.value->>'valor_base')::numeric, (r.value->>'entrada_pct')::numeric,
         (r.value->>'valor_entrada')::numeric, COALESCE(r.value->'parcelas', '{}'::jsonb), (r.ordinality - 1)::int
  FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) WITH ORDINALITY AS r(value, ordinality);

  RETURN p_table;
END;
$$;

-- Publica um rascunho numa única transação: arquiva a publicada do mesmo programa e publica esta.
-- p_validity_confirmation: confirmação de validade feita por p_user neste ato (null quando não foi exigida).
CREATE OR REPLACE FUNCTION public.publish_liberacred_table(p_org uuid, p_table uuid, p_user uuid, p_validity_confirmation jsonb)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_programa text;
BEGIN
  -- Trava o rascunho: duas publicações simultâneas da mesma tabela não passam juntas.
  SELECT programa INTO v_programa
  FROM public.liberacred_tables
  WHERE id = p_table AND organization_id = p_org AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tabela não encontrada ou não está em rascunho';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.liberacred_rows WHERE table_id = p_table) THEN
    RAISE EXCEPTION 'Tabela sem linhas não pode ser publicada';
  END IF;

  UPDATE public.liberacred_tables
  SET status = 'archived'
  WHERE organization_id = p_org AND programa = v_programa AND status = 'published';

  UPDATE public.liberacred_tables
  SET status = 'published', published_at = now(), published_by = p_user,
      validity_confirmed_by = CASE WHEN p_validity_confirmation IS NULL THEN NULL ELSE p_user END,
      validity_confirmed_at = CASE WHEN p_validity_confirmation IS NULL THEN NULL ELSE now() END,
      validity_confirmation = p_validity_confirmation
  WHERE id = p_table;

  RETURN p_table;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Já existe uma tabela publicada para este programa; tente de novo';
END;
$$;

-- Só a service role chama as funções.
REVOKE ALL ON FUNCTION public.record_consorcio_unmatched(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_liberacred_table(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_liberacred_draft(uuid, text, date, text, text, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.replace_liberacred_draft(uuid, uuid, text, date, text, jsonb, text[], jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_consorcio_unmatched(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.publish_liberacred_table(uuid, uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_liberacred_draft(uuid, text, date, text, text, jsonb, jsonb, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.replace_liberacred_draft(uuid, uuid, text, date, text, jsonb, text[], jsonb) TO service_role;

-- Bucket privado para os PDFs de tabela (escrita e leitura só pela API, com a service role).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('price-table-pdfs', 'price-table-pdfs', false, 20971520, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;

-- Custo da leitura de PDF Libera Cred entra em ai_usage_events: mantém todos os valores atuais e soma 'liberacred_import'.
ALTER TABLE ai_usage_events
  DROP CONSTRAINT IF EXISTS ai_usage_events_source_check,
  ADD CONSTRAINT ai_usage_events_source_check CHECK (source IN ('playground', 'trainer', 'image_description', 'import_suggestion', 'task_followup_suggestion', 'seller_message_suggestion', 'liberacred_import'));

-- Semente inicial das regras (o dono revisa na tela antes de ligar). Moto Yamaha até 250cc vai para a variante TOP; acima de 250cc sem TOP.
-- Só entra quando a organização ainda não tem nenhuma regra: rodar o arquivo de novo não recria regras que o dono apagou.
INSERT INTO public.consorcio_model_rules (organization_id, label, aliases, site_bem, produto, observacao, ativo)
SELECT v.* FROM (VALUES
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8'::uuid, 'Factor 150 ED', ARRAY['factor ed','factor 150 ed'], 'FACTOR 150 ED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Factor 150 DX', ARRAY['factor dx','factor 150 dx'], 'FACTOR 150 DX - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Aerox', ARRAY['aerox'], 'AEROX ABS CONNECTED – 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Neos', ARRAY['neos'], 'NEOS CONNECTED - 110%', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'TTR 230', ARRAY['ttr 230','ttr'], 'TTR 230 - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'FZ15 Fazer', ARRAY['fz15','fz 15','fazer 150'], 'FZ15 FAZER ABS - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Crosser S', ARRAY['crosser s','crosser 150 s'], 'CROSSER 150 S ABS CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Crosser Z', ARRAY['crosser z','crosser 150 z'], 'CROSSER 150 Z ABS CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'NMAX', ARRAY['nmax','n max'], 'NMAX CONNECTED 160 ABS - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'R15', ARRAY['r15','r 15','yzf r15'], 'YZF R15 ABS - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'FZ25 Fazer', ARRAY['fz25','fz 25','fazer 250'], 'FZ25 FAZER ABS - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Lander 250', ARRAY['lander','xtz 250'], 'XTZ 250 LANDER ABS CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Fluo', ARRAY['fluo'], 'FLUO ABS HYBRID CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'ZR Hybrid', ARRAY['zr','zr hybrid'], 'YAMAHA ZR HYBRID CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'MT-03', ARRAY['mt 03','mt03'], 'MT 03 ABS CONNECTED', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'R3', ARRAY['r3','yzf r3'], 'YZF R3 ABS CONNECTED', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'XMAX 300', ARRAY['xmax','x max'], 'XMAX 300 CONNECTED', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'MT-07', ARRAY['mt 07','mt07'], 'MT 07 ABS CONNECTED', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Tracer 7', ARRAY['tracer 7','tracer'], 'TRACER 7', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'R7', ARRAY['r7','yzf r7'], 'R7', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Ténéré 700', ARRAY['tenere 700','tenere'], 'TÉNÉRÉ 700', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'CG 160 Fan (Honda)', ARRAY['cg 160 fan','fan 160','cg fan','fan'], 'FACTOR 150 ED', 'Motocicletas', 'Honda: usar o crédito equivalente da Factor 150 ED (sem plano TOP).', true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'CG 160 Titan (Honda)', ARRAY['cg 160 titan','titan 160','cg titan','titan'], 'FZ15 FAZER ABS', 'Motocicletas', 'Honda: usar o crédito equivalente da FZ15 Fazer (sem plano TOP).', true)
) AS v(organization_id, label, aliases, site_bem, produto, observacao, ativo)
-- Sem a organização (banco novo ou de teste) a semente é ignorada em vez de falhar na chave estrangeira.
WHERE EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = v.organization_id)
  AND NOT EXISTS (SELECT 1 FROM public.consorcio_model_rules r WHERE r.organization_id = v.organization_id)
ON CONFLICT (organization_id, label) DO NOTHING;

-- Registro no histórico, no mesmo formato das migrações aplicadas pelo painel (statements = conteúdo integral do arquivo).
-- INSERT sem ON CONFLICT de propósito: se a versão já existir, a transação inteira é abortada.
INSERT INTO supabase_migrations.schema_migrations (version, name, statements, created_by)
VALUES ('20261203120000', 'price_tables', ARRAY[$mig_20261203120000$-- Tabelas de preço editáveis no CRM: regras de modelo do consórcio (qual "bem" do site cotar para cada modelo que o cliente
-- cita), configurações, modelos pedidos sem regra, e tabelas Libera Cred (rascunho, publicada, arquivada) com suas linhas.
-- Só a service role (API) acessa: RLS ligada e nenhuma policy. Idempotente; nada é lido pelo agente até as ferramentas existirem.

-- Regras de modelo do consórcio: uma linha por modelo que a MarIAna pode cotar.
CREATE TABLE IF NOT EXISTS public.consorcio_model_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- Como o cliente fala (ex.: "CG 160 Titan (Honda)").
  label text NOT NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  -- String EXATA do campo bem no site (inclui TOP ou não).
  site_bem text NOT NULL,
  produto text NOT NULL,
  observacao text,
  ativo boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, label)
);
ALTER TABLE public.consorcio_model_rules ENABLE ROW LEVEL SECURITY;

-- Configurações (uma linha por organização; sem linha valem os padrões do código).
CREATE TABLE IF NOT EXISTS public.price_table_settings (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  consorcio_prazos jsonb NOT NULL DEFAULT '{"Motocicletas":[36,48,60,72,80]}'::jsonb,
  consorcio_max_age_hours int NOT NULL DEFAULT 36 CHECK (consorcio_max_age_hours BETWEEN 1 AND 168),
  reduced_quota_notice text NOT NULL DEFAULT 'Esta cota tem parcela reduzida até a contemplação. Até ser contemplado, o crédito considerado é de {credito_ate_contemplacao}, que corresponde a {percentual_ate_contemplacao} do crédito cheio de {credito_cheio}. Depois da contemplação vale o crédito cheio, e as condições dessa fase o consultor explica em detalhe.',
  liberacred_change_alert_pct numeric NOT NULL DEFAULT 15 CHECK (liberacred_change_alert_pct > 0),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.price_table_settings ENABLE ROW LEVEL SECURITY;

-- Modelos pedidos pelo cliente que não casaram com nenhuma regra. Só o texto normalizado e o contador; nada de cliente ou conversa.
CREATE TABLE IF NOT EXISTS public.consorcio_unmatched_queries (
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- Só o texto normalizado do modelo (limite de tamanho: nunca guarda frase de conversa).
  text text NOT NULL CHECK (char_length(text) <= 120),
  occurrences int NOT NULL DEFAULT 1,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, text)
);
ALTER TABLE public.consorcio_unmatched_queries ENABLE ROW LEVEL SECURITY;

-- Tabelas Libera Cred. Uma publicada por organização e programa; publicar arquiva a anterior do mesmo programa.
CREATE TABLE IF NOT EXISTS public.liberacred_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  programa text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  vigente_em date,
  -- Caminho no bucket privado price-table-pdfs.
  source_pdf_path text,
  conditions_text text NOT NULL DEFAULT '',
  extraction_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Ids dos alertas que o dono marcou como conferidos.
  acknowledged_flags text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at timestamptz,
  -- Confirmação explícita do gestor, ao publicar, de que a tabela ainda é a oficial do banco (exigida quando a vigência
  -- tem mais dias que o limite de validade ou quando já houve tabela do mesmo programa com a mesma vigência).
  -- validity_confirmation guarda o que foi confirmado: motivos, vigência, data de envio, validade e nome de quem confirmou.
  validity_confirmed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  validity_confirmed_at timestamptz,
  validity_confirmation jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS liberacred_tables_one_published
  ON public.liberacred_tables (organization_id, programa) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS liberacred_tables_org_created
  ON public.liberacred_tables (organization_id, created_at DESC);
ALTER TABLE public.liberacred_tables ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.liberacred_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid NOT NULL REFERENCES public.liberacred_tables(id) ON DELETE CASCADE,
  modelo text NOT NULL,
  valor_base numeric,
  entrada_pct numeric,
  -- O "valor acumulado" do folder.
  valor_entrada numeric,
  -- prazo -> parcela, ex.: {"12": 946.64, "18": 637.23}.
  parcelas jsonb NOT NULL DEFAULT '{}'::jsonb,
  ordem int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS liberacred_rows_table_ordem ON public.liberacred_rows (table_id, ordem);
ALTER TABLE public.liberacred_rows ENABLE ROW LEVEL SECURITY;

-- Conta mais uma vez que o modelo foi pedido sem regra (upsert que incrementa).
CREATE OR REPLACE FUNCTION public.record_consorcio_unmatched(p_org uuid, p_text text)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
  INSERT INTO public.consorcio_unmatched_queries (organization_id, text)
  VALUES (p_org, left(p_text, 120))
  ON CONFLICT (organization_id, text)
  DO UPDATE SET occurrences = public.consorcio_unmatched_queries.occurrences + 1, last_seen_at = now();
$$;

-- Cria o rascunho com as linhas numa única transação.
CREATE OR REPLACE FUNCTION public.create_liberacred_draft(
  p_org uuid, p_programa text, p_vigente_em date, p_conditions_text text, p_source_pdf_path text,
  p_extraction_flags jsonb, p_rows jsonb, p_user uuid)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.liberacred_tables (organization_id, programa, status, vigente_em, conditions_text, source_pdf_path, extraction_flags, created_by)
  VALUES (p_org, p_programa, 'draft', p_vigente_em, p_conditions_text, p_source_pdf_path, COALESCE(p_extraction_flags, '[]'::jsonb), p_user)
  RETURNING id INTO v_id;

  INSERT INTO public.liberacred_rows (table_id, modelo, valor_base, entrada_pct, valor_entrada, parcelas, ordem)
  SELECT v_id, r.value->>'modelo', (r.value->>'valor_base')::numeric, (r.value->>'entrada_pct')::numeric,
         (r.value->>'valor_entrada')::numeric, COALESCE(r.value->'parcelas', '{}'::jsonb), (r.ordinality - 1)::int
  FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) WITH ORDINALITY AS r(value, ordinality);

  RETURN v_id;
END;
$$;

-- Substitui cabeçalho e linhas de um rascunho numa única transação (a linha fica travada: publicação concorrente espera).
CREATE OR REPLACE FUNCTION public.replace_liberacred_draft(
  p_org uuid, p_table uuid, p_programa text, p_vigente_em date, p_conditions_text text,
  p_rows jsonb, p_acknowledged_flags text[], p_extraction_flags jsonb)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT id INTO v_id
  FROM public.liberacred_tables
  WHERE id = p_table AND organization_id = p_org AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tabela já publicada não pode ser editada';
  END IF;

  UPDATE public.liberacred_tables
  SET programa = p_programa, vigente_em = p_vigente_em, conditions_text = p_conditions_text,
      acknowledged_flags = COALESCE(p_acknowledged_flags, '{}'), extraction_flags = COALESCE(p_extraction_flags, '[]'::jsonb)
  WHERE id = p_table;

  DELETE FROM public.liberacred_rows WHERE table_id = p_table;

  INSERT INTO public.liberacred_rows (table_id, modelo, valor_base, entrada_pct, valor_entrada, parcelas, ordem)
  SELECT p_table, r.value->>'modelo', (r.value->>'valor_base')::numeric, (r.value->>'entrada_pct')::numeric,
         (r.value->>'valor_entrada')::numeric, COALESCE(r.value->'parcelas', '{}'::jsonb), (r.ordinality - 1)::int
  FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) WITH ORDINALITY AS r(value, ordinality);

  RETURN p_table;
END;
$$;

-- Publica um rascunho numa única transação: arquiva a publicada do mesmo programa e publica esta.
-- p_validity_confirmation: confirmação de validade feita por p_user neste ato (null quando não foi exigida).
CREATE OR REPLACE FUNCTION public.publish_liberacred_table(p_org uuid, p_table uuid, p_user uuid, p_validity_confirmation jsonb)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_programa text;
BEGIN
  -- Trava o rascunho: duas publicações simultâneas da mesma tabela não passam juntas.
  SELECT programa INTO v_programa
  FROM public.liberacred_tables
  WHERE id = p_table AND organization_id = p_org AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tabela não encontrada ou não está em rascunho';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.liberacred_rows WHERE table_id = p_table) THEN
    RAISE EXCEPTION 'Tabela sem linhas não pode ser publicada';
  END IF;

  UPDATE public.liberacred_tables
  SET status = 'archived'
  WHERE organization_id = p_org AND programa = v_programa AND status = 'published';

  UPDATE public.liberacred_tables
  SET status = 'published', published_at = now(), published_by = p_user,
      validity_confirmed_by = CASE WHEN p_validity_confirmation IS NULL THEN NULL ELSE p_user END,
      validity_confirmed_at = CASE WHEN p_validity_confirmation IS NULL THEN NULL ELSE now() END,
      validity_confirmation = p_validity_confirmation
  WHERE id = p_table;

  RETURN p_table;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Já existe uma tabela publicada para este programa; tente de novo';
END;
$$;

-- Só a service role chama as funções.
REVOKE ALL ON FUNCTION public.record_consorcio_unmatched(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_liberacred_table(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_liberacred_draft(uuid, text, date, text, text, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.replace_liberacred_draft(uuid, uuid, text, date, text, jsonb, text[], jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_consorcio_unmatched(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.publish_liberacred_table(uuid, uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_liberacred_draft(uuid, text, date, text, text, jsonb, jsonb, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.replace_liberacred_draft(uuid, uuid, text, date, text, jsonb, text[], jsonb) TO service_role;

-- Bucket privado para os PDFs de tabela (escrita e leitura só pela API, com a service role).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('price-table-pdfs', 'price-table-pdfs', false, 20971520, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;

-- Custo da leitura de PDF Libera Cred entra em ai_usage_events: mantém todos os valores atuais e soma 'liberacred_import'.
ALTER TABLE ai_usage_events
  DROP CONSTRAINT IF EXISTS ai_usage_events_source_check,
  ADD CONSTRAINT ai_usage_events_source_check CHECK (source IN ('playground', 'trainer', 'image_description', 'import_suggestion', 'task_followup_suggestion', 'seller_message_suggestion', 'liberacred_import'));

-- Semente inicial das regras (o dono revisa na tela antes de ligar). Moto Yamaha até 250cc vai para a variante TOP; acima de 250cc sem TOP.
-- Só entra quando a organização ainda não tem nenhuma regra: rodar o arquivo de novo não recria regras que o dono apagou.
INSERT INTO public.consorcio_model_rules (organization_id, label, aliases, site_bem, produto, observacao, ativo)
SELECT v.* FROM (VALUES
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8'::uuid, 'Factor 150 ED', ARRAY['factor ed','factor 150 ed'], 'FACTOR 150 ED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Factor 150 DX', ARRAY['factor dx','factor 150 dx'], 'FACTOR 150 DX - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Aerox', ARRAY['aerox'], 'AEROX ABS CONNECTED – 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Neos', ARRAY['neos'], 'NEOS CONNECTED - 110%', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'TTR 230', ARRAY['ttr 230','ttr'], 'TTR 230 - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'FZ15 Fazer', ARRAY['fz15','fz 15','fazer 150'], 'FZ15 FAZER ABS - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Crosser S', ARRAY['crosser s','crosser 150 s'], 'CROSSER 150 S ABS CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Crosser Z', ARRAY['crosser z','crosser 150 z'], 'CROSSER 150 Z ABS CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'NMAX', ARRAY['nmax','n max'], 'NMAX CONNECTED 160 ABS - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'R15', ARRAY['r15','r 15','yzf r15'], 'YZF R15 ABS - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'FZ25 Fazer', ARRAY['fz25','fz 25','fazer 250'], 'FZ25 FAZER ABS - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Lander 250', ARRAY['lander','xtz 250'], 'XTZ 250 LANDER ABS CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Fluo', ARRAY['fluo'], 'FLUO ABS HYBRID CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'ZR Hybrid', ARRAY['zr','zr hybrid'], 'YAMAHA ZR HYBRID CONNECTED - 110% TOP', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'MT-03', ARRAY['mt 03','mt03'], 'MT 03 ABS CONNECTED', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'R3', ARRAY['r3','yzf r3'], 'YZF R3 ABS CONNECTED', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'XMAX 300', ARRAY['xmax','x max'], 'XMAX 300 CONNECTED', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'MT-07', ARRAY['mt 07','mt07'], 'MT 07 ABS CONNECTED', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Tracer 7', ARRAY['tracer 7','tracer'], 'TRACER 7', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'R7', ARRAY['r7','yzf r7'], 'R7', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'Ténéré 700', ARRAY['tenere 700','tenere'], 'TÉNÉRÉ 700', 'Motocicletas', NULL, true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'CG 160 Fan (Honda)', ARRAY['cg 160 fan','fan 160','cg fan','fan'], 'FACTOR 150 ED', 'Motocicletas', 'Honda: usar o crédito equivalente da Factor 150 ED (sem plano TOP).', true),
  ('cf01d00d-77f9-42bf-afd7-f22819f201c8', 'CG 160 Titan (Honda)', ARRAY['cg 160 titan','titan 160','cg titan','titan'], 'FZ15 FAZER ABS', 'Motocicletas', 'Honda: usar o crédito equivalente da FZ15 Fazer (sem plano TOP).', true)
) AS v(organization_id, label, aliases, site_bem, produto, observacao, ativo)
-- Sem a organização (banco novo ou de teste) a semente é ignorada em vez de falhar na chave estrangeira.
WHERE EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = v.organization_id)
  AND NOT EXISTS (SELECT 1 FROM public.consorcio_model_rules r WHERE r.organization_id = v.organization_id)
ON CONFLICT (organization_id, label) DO NOTHING;
$mig_20261203120000$], 'sql_editor_pr146');

COMMIT;
