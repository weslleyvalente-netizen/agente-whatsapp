-- Resultado explícito ao concluir um atendimento; não encerra a conversa ou envia mensagens.
ALTER TABLE public.sales_attendance_actions ADD COLUMN completion_result text;
GRANT UPDATE(completion_result) ON public.sales_attendance_actions TO service_role;

CREATE FUNCTION public.complete_sales_attendance(p_org uuid,p_opportunity uuid,p_actor uuid,p_request uuid,p_result text,p_return_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE o public.opportunities; prior public.sales_attendance_actions; base_action text; result jsonb; label text; tz text;
BEGIN
 SELECT * INTO o FROM public.opportunities WHERE id=p_opportunity AND organization_id=p_org FOR UPDATE;
 IF o.id IS NULL THEN RAISE EXCEPTION 'Negócio não encontrado'; END IF;
 IF p_result IS NULL OR p_result IN('','schedule') THEN RAISE EXCEPTION 'Escolha o resultado do atendimento'; END IF;
 IF p_result='waiting_bank' AND o.operation NOT IN('financing','contemplated_letter') THEN RAISE EXCEPTION 'Espera bancária incompatível com este funil'; END IF;
 SELECT * INTO prior FROM public.sales_attendance_actions WHERE request_id=p_request;
 IF prior.request_id IS NOT NULL AND prior.completion_result IS DISTINCT FROM p_result THEN RAISE EXCEPTION 'Chave de ação reutilizada com outro resultado'; END IF;
 base_action:=CASE WHEN p_result IN('waiting_customer','waiting_bank','continue_later') THEN 'schedule' ELSE p_result END;
 -- A RPC original valida organização, flag, responsável/gestor, modalidade, prazo e idempotência.
 result:=public.record_sales_attendance_action(p_org,p_opportunity,p_actor,p_request,base_action,p_return_at);
 IF prior.request_id IS NOT NULL THEN RETURN result; END IF;
 UPDATE public.sales_attendance_actions SET completion_result=p_result WHERE request_id=p_request AND organization_id=p_org;
 IF p_result IN('waiting_customer','waiting_bank','continue_later') THEN
  label:=CASE p_result WHEN 'waiting_customer' THEN 'Aguardar cliente e conferir retorno' WHEN 'waiting_bank' THEN 'Conferir resultado do banco' ELSE 'Continuar atendimento no retorno agendado' END;
  SELECT coalesce(settings->'business_calendar'->>'timeZone','America/Sao_Paulo') INTO tz FROM public.organizations WHERE id=p_org;
  UPDATE public.opportunities SET next_action=label,waiting_on=CASE p_result WHEN 'waiting_customer' THEN 'customer' WHEN 'waiting_bank' THEN 'bank_or_admin' ELSE 'team' END,waiting_on_until=(p_return_at AT TIME ZONE tz)::date WHERE id=p_opportunity AND organization_id=p_org;
  INSERT INTO public.opportunity_events(organization_id,opportunity_id,event_type,previous_value,new_value,evidence,changed_by_type,changed_by_id)
  VALUES(p_org,p_opportunity,'next_action_updated',jsonb_build_object('next_action',o.next_action,'waiting_on',o.waiting_on),jsonb_build_object('completion_result',p_result,'return_at',p_return_at,'request_id',p_request),label||' — resultado declarado pelo vendedor; etapa comercial preservada.','human',p_actor);
 END IF;
 SELECT * INTO o FROM public.opportunities WHERE id=p_opportunity AND organization_id=p_org;
 RETURN to_jsonb(o);
END $$;
REVOKE ALL ON FUNCTION public.complete_sales_attendance(uuid,uuid,uuid,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.complete_sales_attendance(uuid,uuid,uuid,uuid,text,timestamptz) TO service_role;
