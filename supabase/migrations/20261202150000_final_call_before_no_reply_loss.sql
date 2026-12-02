-- A despedida da cadência pode encerrar o contato automatizado, mas não pode
-- marcar o negócio como perdido enquanto a ligação final do vendedor estiver aberta.
CREATE OR REPLACE FUNCTION public.apply_no_reply_closure(p_message uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE m public.messages; c public.conversations; ids uuid[]; n integer := 0; v_days integer; v_last text; v_anchor timestamptz;
        v_target uuid; v_skip text; o public.opportunities;
BEGIN
  SELECT * INTO m FROM public.messages WHERE id = p_message FOR UPDATE;
  IF NOT FOUND OR m.evolution_message_id IS NULL OR coalesce(m.metadata, '{}'::jsonb) ? 'closure_applied_at' THEN RETURN 0; END IF;
  IF NOT (coalesce(m.metadata, '{}'::jsonb) ? 'no_reply_closure' OR m.metadata->'low_intent_followup'->>'stage' = '3') THEN RETURN 0; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = m.organization_id AND settings->'no_reply_closure_enabled' = 'true'::jsonb
                  AND settings->>'no_reply_closure_started_at' IS NOT NULL AND m.created_at >= (settings->>'no_reply_closure_started_at')::timestamptz) THEN RETURN 0; END IF;
  SELECT * INTO c FROM public.conversations WHERE id = m.conversation_id;
  ids := public._contact_identity_ids(m.organization_id, c.contact_id);
  PERFORM 1 FROM public.wa_contacts WHERE organization_id = m.organization_id AND id = ANY (ids) ORDER BY id FOR NO KEY UPDATE;
  v_anchor := (SELECT max(x.created_at) FROM public.messages x JOIN public.conversations cc ON cc.id = x.conversation_id
                WHERE cc.organization_id = m.organization_id AND cc.contact_id = ANY (ids) AND x.role = 'contact' AND x.created_at < m.created_at);

  IF EXISTS (SELECT 1 FROM public.messages x JOIN public.conversations cc ON cc.id = x.conversation_id
              WHERE cc.organization_id = m.organization_id AND cc.contact_id = ANY (ids) AND x.role = 'contact' AND x.created_at > m.created_at) THEN
    v_skip := 'customer_replied';
  ELSIF EXISTS (SELECT 1 FROM public.seller_commitments sc WHERE sc.organization_id = m.organization_id AND sc.contact_id = ANY (ids) AND sc.resolved_at IS NULL) THEN
    v_skip := 'seller_commitment_open';
  ELSIF coalesce(m.metadata->>'final_call_required', 'false') = 'true' THEN
    v_skip := 'seller_final_call_pending';
  ELSIF EXISTS (SELECT 1 FROM public.tasks t WHERE t.organization_id = m.organization_id AND t.contact_id = ANY (ids) AND t.status IN ('pending', 'in_progress', 'rescheduled')
                 AND t.due_date > (now() AT TIME ZONE 'America/Sao_Paulo')::date) THEN
    v_skip := 'return_scheduled';
  ELSIF EXISTS (SELECT 1 FROM public.proposal_followups f JOIN public.conversations cc ON cc.id = f.conversation_id
                 WHERE f.organization_id = m.organization_id AND cc.contact_id = ANY (ids) AND f.sent_at >= coalesce(v_anchor, c.created_at)) THEN
    v_skip := 'proposal_sent';
  END IF;

  IF v_skip IS NULL THEN
    IF m.metadata ? 'no_reply_closure' THEN
      v_target := nullif(m.metadata->'no_reply_closure'->>'opportunity_id', '')::uuid;
    ELSIF (SELECT count(*) FROM public.opportunities x WHERE x.organization_id = m.organization_id AND x.contact_id = ANY (ids) AND x.status = 'open') = 1 THEN
      SELECT x.id INTO v_target FROM public.opportunities x WHERE x.organization_id = m.organization_id AND x.contact_id = ANY (ids) AND x.status = 'open';
    END IF;

    IF v_target IS NOT NULL THEN
      SELECT * INTO o FROM public.opportunities x
       WHERE x.id = v_target AND x.organization_id = m.organization_id AND x.contact_id = ANY (ids) AND x.status = 'open' AND x.created_at < m.created_at
         AND x.stage IN ('interest_received', 'qualification') AND coalesce(x.sale_amount, 0) = 0 AND coalesce(x.credit_amount, 0) = 0 AND x.frozen_until IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.opportunity_events e WHERE e.opportunity_id = x.id AND e.changed_by_type = 'human' AND e.created_at > m.created_at)
       FOR UPDATE;
      IF o.id IS NULL THEN v_skip := 'opportunity_changed'; END IF;
    END IF;

    IF o.id IS NOT NULL THEN
      v_days := coalesce((m.metadata->'no_reply_closure'->>'followup_days')::integer,
                         (SELECT count(DISTINCT (x.created_at AT TIME ZONE 'America/Sao_Paulo')::date) FROM public.messages x
                           WHERE x.conversation_id = m.conversation_id AND x.role IN ('agent', 'human_agent') AND x.id <> m.id AND x.evolution_message_id IS NOT NULL
                             AND x.created_at >= coalesce(v_anchor, c.created_at))::integer);
      v_last := to_char((SELECT max(x.created_at) FROM public.messages x WHERE x.conversation_id = m.conversation_id AND x.role IN ('agent', 'human_agent') AND x.id <> m.id
                          AND x.created_at < m.created_at) AT TIME ZONE 'America/Sao_Paulo', 'DD/MM');
      UPDATE public.opportunities SET status = 'lost', lost_reason = 'sem_resposta', resume_date = NULL, last_progress_at = now() WHERE id = o.id;
      INSERT INTO public.opportunity_events(organization_id, opportunity_id, event_type, previous_value, new_value, evidence, changed_by_type)
      VALUES (m.organization_id, o.id, 'lost', jsonb_build_object('status', o.status),
              jsonb_build_object('status', 'lost', 'lost_reason', 'sem_resposta', 'resume_date', NULL, 'source', 'no_reply_closure', 'message_id', m.id),
              'Encerramento automático: ' || greatest(v_days - 1, 0) || ' follow-ups sem resposta (último em ' || coalesce(v_last, '-') || ')', 'ai');
      n := 1;
    END IF;

    IF v_skip IS NULL THEN
      WITH cancelled AS (
        UPDATE public.tasks SET status = 'cancelled'
         WHERE organization_id = m.organization_id AND conversation_id = m.conversation_id AND type = 'customer_unresponsive'
           AND created_by_type = 'ai' AND status IN ('pending', 'in_progress', 'rescheduled')
        RETURNING id)
      INSERT INTO public.task_events(task_id, organization_id, event_type, note, created_by_type)
      SELECT id, m.organization_id, 'cancelled', 'Encerramento automático enviado (mensagem ' || m.id::text || ')', 'ai' FROM cancelled;
    END IF;
  END IF;
  UPDATE public.messages SET metadata = coalesce(metadata, '{}'::jsonb)
         || jsonb_build_object('closure_applied_at', now(), 'closure_lost_count', n)
         || CASE WHEN v_skip IS NOT NULL THEN jsonb_build_object('closure_skipped', v_skip) ELSE '{}'::jsonb END
   WHERE id = m.id;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.apply_no_reply_closure(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_no_reply_closure(uuid) TO service_role;
