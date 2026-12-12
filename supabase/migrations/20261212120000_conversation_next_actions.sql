-- PR 1 da próxima ação agendada por conversa. Aditivo, SEM consumidor e DESLIGADO por padrão:
-- as funções só gravam quando settings.conversation_next_actions_enabled = true. Nenhuma tabela existente é alterada.
-- Rollback: DROP TABLE public.conversation_next_actions CASCADE e DROP das 4 funções (nada mais depende delas neste PR).
CREATE TABLE public.conversation_next_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES public.organizations(id),
 conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK (kind IN ('followup_1','followup_2','farewell','stalled_negotiation','ad_closure')),
 anchor_message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
 due_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'scheduled' CHECK (state IN ('scheduled','claimed','done','cancelled','skipped')),
 reason text,
 attempts integer NOT NULL DEFAULT 0,
 claimed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE (conversation_id, kind, anchor_message_id)
);
-- No máximo uma ação ativa por conversa; a consulta do worker usa o índice parcial de vencimento (custo ∝ vencidas, não ∝ conversas).
CREATE UNIQUE INDEX conversation_next_actions_one_active ON public.conversation_next_actions(conversation_id) WHERE state IN ('scheduled','claimed');
CREATE INDEX conversation_next_actions_due ON public.conversation_next_actions(due_at) WHERE state='scheduled';
CREATE INDEX conversation_next_actions_claimed ON public.conversation_next_actions(claimed_at) WHERE state='claimed';
ALTER TABLE public.conversation_next_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversation_next_actions FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.conversation_next_actions TO service_role;

-- Agenda (ou reagenda) a próxima ação. Idempotente por (conversa, tipo, mensagem âncora). Retorna o id ou NULL se desligado/sem efeito.
CREATE FUNCTION public.schedule_next_action(p_org uuid,p_conversation uuid,p_kind text,p_anchor uuid,p_due timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE v_id uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.organizations WHERE id=p_org AND settings->'conversation_next_actions_enabled'='true'::jsonb) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.conversations WHERE id=p_conversation AND organization_id=p_org) THEN RAISE EXCEPTION 'Conversa não pertence à organização'; END IF;
 -- Mesma ação já registrada para esta âncora: não recria (evita reenvio depois de done/cancelled/skipped).
 SELECT id INTO v_id FROM public.conversation_next_actions WHERE conversation_id=p_conversation AND kind=p_kind AND anchor_message_id=p_anchor;
 IF v_id IS NOT NULL THEN RETURN v_id; END IF;
 -- Uma ação ativa por conversa: a nova (outro tipo ou âncora) substitui a pendente que ainda não foi tomada.
 UPDATE public.conversation_next_actions SET state='cancelled',reason='replaced',updated_at=clock_timestamp()
  WHERE conversation_id=p_conversation AND state='scheduled';
 INSERT INTO public.conversation_next_actions(organization_id,conversation_id,kind,anchor_message_id,due_at)
  VALUES(p_org,p_conversation,p_kind,p_anchor,p_due)
  ON CONFLICT DO NOTHING RETURNING id INTO v_id;
 RETURN v_id; -- NULL se havia uma ação já tomada (claimed) na conversa: não agenda por cima dela
END $$;

-- Cancela o que ainda não foi tomado (mensagem do cliente, vendedor assumiu, tarefa, estágio avançado...). Retorna quantas cancelou.
CREATE FUNCTION public.cancel_next_actions(p_org uuid,p_conversation uuid,p_reason text)
RETURNS integer LANGUAGE sql SECURITY INVOKER SET search_path=public,pg_temp AS $$
 WITH c AS (
  UPDATE public.conversation_next_actions SET state='cancelled',reason=left(p_reason,120),updated_at=clock_timestamp()
   WHERE organization_id=p_org AND conversation_id=p_conversation AND state IN ('scheduled','claimed') RETURNING 1)
 SELECT count(*)::integer FROM c
$$;

-- Toma as vencidas em lote pequeno, sem disputa entre workers (SKIP LOCKED). Teto de lote 20. Ações 'claimed' há mais de 30 min voltam à fila.
CREATE FUNCTION public.claim_due_next_actions(p_org uuid,p_limit integer,p_now timestamptz DEFAULT now())
RETURNS TABLE(id uuid,conversation_id uuid,kind text,anchor_message_id uuid,due_at timestamptz,attempts integer)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
BEGIN
 -- Qualificado (o): as colunas de saída (id, kind...) do RETURNS TABLE colidem com nomes sem prefixo.
 IF NOT EXISTS(SELECT 1 FROM public.organizations o WHERE o.id=p_org AND o.settings->'conversation_next_actions_enabled'='true'::jsonb) THEN RETURN; END IF;
 UPDATE public.conversation_next_actions a SET state='scheduled',claimed_at=NULL,updated_at=clock_timestamp()
  WHERE a.organization_id=p_org AND a.state='claimed' AND a.claimed_at<p_now-interval '30 minutes' AND a.attempts<3;
 UPDATE public.conversation_next_actions a SET state='skipped',reason='max_attempts',updated_at=clock_timestamp()
  WHERE a.organization_id=p_org AND a.state='claimed' AND a.claimed_at<p_now-interval '30 minutes' AND a.attempts>=3;
 RETURN QUERY
  WITH due AS (
   SELECT a.id FROM public.conversation_next_actions a
    WHERE a.organization_id=p_org AND a.state='scheduled' AND a.due_at<=p_now
    ORDER BY a.due_at LIMIT greatest(1,least(coalesce(p_limit,1),20)) FOR UPDATE SKIP LOCKED)
  UPDATE public.conversation_next_actions a SET state='claimed',claimed_at=p_now,attempts=a.attempts+1,updated_at=clock_timestamp()
   FROM due WHERE a.id=due.id
  RETURNING a.id,a.conversation_id,a.kind,a.anchor_message_id,a.due_at,a.attempts;
END $$;

-- Encerra uma ação tomada: done (enviou) ou skipped (revalidação reprovou; reason diz o porquê). Só mexe em 'claimed'.
CREATE FUNCTION public.finish_next_action(p_org uuid,p_id uuid,p_state text,p_reason text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE n integer;
BEGIN
 IF p_state NOT IN ('done','skipped') THEN RAISE EXCEPTION 'Estado final inválido'; END IF;
 UPDATE public.conversation_next_actions SET state=p_state,reason=left(p_reason,120),updated_at=clock_timestamp()
  WHERE id=p_id AND organization_id=p_org AND state='claimed';
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n=1;
END $$;

REVOKE ALL ON FUNCTION public.schedule_next_action(uuid,uuid,text,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cancel_next_actions(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.claim_due_next_actions(uuid,integer,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.finish_next_action(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_next_action(uuid,uuid,text,uuid,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_next_actions(uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_due_next_actions(uuid,integer,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_next_action(uuid,uuid,text,text) TO service_role;
