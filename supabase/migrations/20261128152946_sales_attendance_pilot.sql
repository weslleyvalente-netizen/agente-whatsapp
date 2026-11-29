-- Piloto aditivo, desligado por padrão. Não altera carteira, atribuição nem mensagens.
-- Rollback operacional: desligar sales_attendance_pilot_enabled. Preservar histórico e retornos.
CREATE TABLE public.sales_attendance_actions (
 request_id uuid PRIMARY KEY,
 organization_id uuid NOT NULL REFERENCES public.organizations(id),
 opportunity_id uuid NOT NULL REFERENCES public.opportunities(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),
 action text NOT NULL CHECK (action IN ('qualification','compatible_letter_search','proposal_sent','analysis_transfer','simulation_sent','negotiation','formalization','decision_negotiation','membership','documentation','awaiting_simulation','bank_analysis','conditions_approved_negotiation','financing_rejected','plan_term_presented','decision_objections','schedule')),
 return_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX sales_attendance_actions_opportunity ON public.sales_attendance_actions(organization_id,opportunity_id,created_at DESC,request_id);
ALTER TABLE public.sales_attendance_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sales_attendance_actions FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.sales_attendance_actions TO service_role;

CREATE FUNCTION public.record_sales_attendance_action(p_org uuid,p_opportunity uuid,p_actor uuid,p_request uuid,p_action text,p_return_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE o public.opportunities; prior public.sales_attendance_actions; target text; new_stage text; action_label text; next_text text; tz text;
 stages text[];
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.organizations WHERE id=p_org AND settings->'sales_attendance_pilot_enabled'='true'::jsonb) THEN RAISE EXCEPTION 'Nova fila de atendimento desligada'; END IF;
 SELECT * INTO o FROM public.opportunities WHERE id=p_opportunity AND organization_id=p_org FOR UPDATE;
 IF o.id IS NULL THEN RAISE EXCEPTION 'Negócio não encontrado'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.organization_members WHERE organization_id=p_org AND user_id=p_actor AND (role IN('owner','admin') OR o.owner_id=p_actor)) THEN RAISE EXCEPTION 'Somente responsável ou gestor pode agir'; END IF;
 SELECT * INTO prior FROM public.sales_attendance_actions WHERE request_id=p_request;
 IF prior.request_id IS NOT NULL THEN
  IF prior.organization_id<>p_org OR prior.opportunity_id<>p_opportunity OR prior.actor_id<>p_actor OR prior.action IS DISTINCT FROM p_action OR prior.return_at IS DISTINCT FROM p_return_at THEN RAISE EXCEPTION 'Chave de ação reutilizada com dados diferentes'; END IF;
  RETURN to_jsonb(o);
 END IF;
 stages := CASE o.operation
 WHEN 'vehicle_sale' THEN ARRAY['interest_received','qualification','proposal_sent','negotiation','formalization']
 WHEN 'consortium' THEN ARRAY['interest_received','qualification','simulation_sent','decision_negotiation','membership']
 WHEN 'financing' THEN ARRAY['interest_received','qualification','documentation','awaiting_simulation','bank_analysis','conditions_approved_negotiation','financing_rejected','formalization']
 WHEN 'libera_cred' THEN ARRAY['interest_received','qualification','plan_term_presented','decision_objections','membership']
 WHEN 'contemplated_letter' THEN ARRAY['interest_received','qualification','compatible_letter_search','proposal_sent','analysis_transfer'] ELSE ARRAY[]::text[] END;
 IF o.status<>'open' THEN RAISE EXCEPTION 'Negócio precisa estar aberto'; END IF;
 IF p_action IS NULL OR p_action='interest_received' OR p_action<>'schedule' AND NOT(p_action=ANY(stages)) THEN RAISE EXCEPTION 'Ação inválida para este funil'; END IF;
 IF p_return_at IS NULL OR p_return_at<=now() THEN RAISE EXCEPTION 'Retorno precisa estar no futuro'; END IF;
 IF p_request IS NULL THEN RAISE EXCEPTION 'Chave de ação obrigatória'; END IF;
 SELECT coalesce(settings->'business_calendar'->>'timeZone','America/Sao_Paulo') INTO tz FROM public.organizations WHERE id=p_org;
 target := CASE WHEN p_action='schedule' THEN o.stage ELSE p_action END;
 -- Financiamento tem resultados alternativos e nova tentativa; não é uma lista linear.
 new_stage := CASE WHEN o.operation='financing' AND o.stage IN('awaiting_simulation','bank_analysis','conditions_approved_negotiation','financing_rejected') AND target IN('awaiting_simulation','bank_analysis','conditions_approved_negotiation','financing_rejected') THEN target
 WHEN coalesce(array_position(stages,target),0)>coalesce(array_position(stages,o.stage),0) THEN target ELSE o.stage END;
 action_label := CASE p_action
 WHEN 'qualification' THEN 'Defini o perfil' WHEN 'compatible_letter_search' THEN 'Buscar carta'
 WHEN 'proposal_sent' THEN CASE WHEN o.operation='contemplated_letter' THEN 'Enviei opções' ELSE 'Enviei proposta' END
 WHEN 'analysis_transfer' THEN 'Iniciar análise/transferência' WHEN 'simulation_sent' THEN 'Enviei simulação'
 WHEN 'negotiation' THEN 'Iniciar negociação' WHEN 'formalization' THEN 'Iniciar formalização'
 WHEN 'decision_negotiation' THEN 'Iniciar negociação' WHEN 'membership' THEN 'Iniciar adesão'
 WHEN 'documentation' THEN 'Solicitei documentos' WHEN 'awaiting_simulation' THEN 'Solicitar simulação'
 WHEN 'bank_analysis' THEN 'Enviei para análise bancária' WHEN 'conditions_approved_negotiation' THEN 'Registrar aprovação'
 WHEN 'financing_rejected' THEN 'Registrar reprovação' WHEN 'plan_term_presented' THEN 'Apresentei plano e parcelas'
 WHEN 'decision_objections' THEN 'Tratar dúvidas e objeções' ELSE 'Agendar retorno' END;
 next_text := CASE WHEN p_action='schedule' OR new_stage=o.stage AND coalesce(array_position(stages,target),0)<coalesce(array_position(stages,o.stage),0) THEN coalesce(nullif(o.next_action,''),'Retomar atendimento')
 WHEN p_action IN('proposal_sent','simulation_sent','plan_term_presented') THEN 'Acompanhar proposta e condições apresentadas'
 WHEN p_action='compatible_letter_search' THEN 'Conferir opções de carta disponíveis'
 WHEN p_action='bank_analysis' THEN 'Aguardar resultado da análise bancária'
 WHEN p_action='conditions_approved_negotiation' THEN 'Apresentar condições aprovadas e negociar'
 WHEN p_action='financing_rejected' THEN 'Combinar nova tentativa de financiamento'
 WHEN p_action='awaiting_simulation' THEN 'Rodar simulação de financiamento'
 ELSE 'Acompanhar: '||action_label END;
 INSERT INTO public.sales_attendance_actions(request_id,organization_id,opportunity_id,actor_id,action,return_at) VALUES(p_request,p_org,p_opportunity,p_actor,p_action,p_return_at);
 UPDATE public.opportunities SET stage=new_stage,last_progress_at=CASE WHEN stage<>new_stage THEN now() ELSE last_progress_at END,
  next_action=next_text,next_action_due_date=(p_return_at AT TIME ZONE tz)::date,
  waiting_on=CASE WHEN p_action='bank_analysis' AND new_stage='bank_analysis' THEN 'bank_or_admin' WHEN new_stage=o.stage AND coalesce(array_position(stages,target),0)<coalesce(array_position(stages,o.stage),0) THEN waiting_on WHEN p_action IN('proposal_sent','simulation_sent','plan_term_presented') AND new_stage IN('proposal_sent','simulation_sent','plan_term_presented') THEN 'customer' WHEN p_action='schedule' THEN waiting_on ELSE 'team' END,
  waiting_on_until=CASE WHEN p_action='schedule' THEN (p_return_at AT TIME ZONE tz)::date ELSE NULL END
 WHERE id=o.id AND organization_id=p_org;
 IF new_stage<>o.stage THEN
  INSERT INTO public.opportunity_events(organization_id,opportunity_id,event_type,previous_value,new_value,evidence,changed_by_type,changed_by_id)
  VALUES(p_org,o.id,'stage_changed',jsonb_build_object('stage',o.stage),jsonb_build_object('stage',new_stage,'source','sales_attendance_action','request_id',p_request),action_label||' — declaração manual do vendedor em '||now()::text,'human',p_actor);
 END IF;
 INSERT INTO public.opportunity_events(organization_id,opportunity_id,event_type,previous_value,new_value,evidence,changed_by_type,changed_by_id)
 VALUES(p_org,o.id,'next_action_updated',jsonb_build_object('next_action',o.next_action,'next_action_due_date',o.next_action_due_date),jsonb_build_object('action',p_action,'return_at',p_return_at,'source','sales_attendance_action','request_id',p_request),action_label||' — retorno programado. Declaração manual; não comprova entrega de mensagem.','human',p_actor);
 SELECT * INTO o FROM public.opportunities WHERE id=o.id AND organization_id=p_org;
 RETURN to_jsonb(o);
END $$;
REVOKE ALL ON FUNCTION public.record_sales_attendance_action(uuid,uuid,uuid,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_sales_attendance_action(uuid,uuid,uuid,uuid,text,timestamptz) TO service_role;

-- Insumos só dos contatos autorizados e em lotes pequenos; nenhuma leitura global de mensagens.
CREATE FUNCTION public.sales_attendance_message_state(p_org uuid,p_contacts uuid[])
RETURNS TABLE(contact_id uuid,conversation_id uuid,had_human_reply boolean,pending_handoff_at timestamptz,waiting_since timestamptz,unanswered_contents text[],latest_human_reply_at timestamptz,latest_customer_content text,latest_customer_at timestamptz,unanswered_truncated boolean,conversation_status text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $$
 SELECT c.contact_id,c.id,h.at IS NOT NULL,ho.at,u.at,u.contents,h.at,lc.content,lc.created_at,coalesce(u.truncated,false),c.status
 FROM public.conversations c
 LEFT JOIN LATERAL(SELECT m.content,m.created_at FROM public.messages m WHERE m.organization_id=p_org AND m.conversation_id=c.id AND m.role='contact' ORDER BY m.created_at DESC LIMIT 1)lc ON true
 LEFT JOIN LATERAL(SELECT m.created_at AS at FROM public.messages m WHERE m.organization_id=p_org AND m.conversation_id=c.id AND m.role='human_agent' AND m.evolution_message_id IS NOT NULL AND coalesce(m.metadata->>'send_failed_at','')='' AND coalesce(m.metadata->>'after_hours_pending','')='' ORDER BY m.created_at DESC LIMIT 1)h ON true
 LEFT JOIN LATERAL(SELECT max(he.handed_at) AS at FROM public.handoff_events he WHERE he.organization_id=p_org AND he.conversation_id=c.id AND he.trigger_type IN('request_human','painel_manual','sistema_sem_resposta') AND he.handed_at>coalesce(h.at,'-infinity'::timestamptz))ho ON true
 LEFT JOIN LATERAL(SELECT min(m.created_at) AS at,(array_agg(left(m.content,1000) ORDER BY m.created_at DESC))[1:20] AS contents,count(*)>20 AS truncated FROM public.messages m WHERE m.organization_id=p_org AND m.conversation_id=c.id AND m.role='contact' AND m.created_at>coalesce(h.at,'-infinity'::timestamptz))u ON true
 WHERE c.organization_id=p_org AND c.contact_id=ANY(p_contacts) AND cardinality(p_contacts)<=100;
$$;
REVOKE ALL ON FUNCTION public.sales_attendance_message_state(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sales_attendance_message_state(uuid,uuid[]) TO service_role;
