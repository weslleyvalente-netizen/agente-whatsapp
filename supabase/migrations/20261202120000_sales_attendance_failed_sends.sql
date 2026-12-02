DROP FUNCTION public.sales_attendance_message_state(uuid,uuid[]);

CREATE FUNCTION public.sales_attendance_message_state(p_org uuid,p_contacts uuid[])
RETURNS TABLE(contact_id uuid,conversation_id uuid,had_human_reply boolean,pending_handoff_at timestamptz,waiting_since timestamptz,unanswered_contents text[],latest_human_reply_at timestamptz,latest_customer_content text,latest_customer_at timestamptz,unanswered_truncated boolean,conversation_status text,latest_failed_human_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $$
 SELECT c.contact_id,c.id,h.at IS NOT NULL,ho.at,u.at,u.contents,h.at,lc.content,lc.created_at,coalesce(u.truncated,false),c.status,f.at
 FROM public.conversations c
 LEFT JOIN LATERAL(SELECT m.content,m.created_at FROM public.messages m WHERE m.organization_id=p_org AND m.conversation_id=c.id AND m.role='contact' ORDER BY m.created_at DESC LIMIT 1)lc ON true
 LEFT JOIN LATERAL(SELECT m.created_at AS at FROM public.messages m WHERE m.organization_id=p_org AND m.conversation_id=c.id AND m.role='human_agent' AND m.evolution_message_id IS NOT NULL AND coalesce(m.metadata->>'send_failed_at','')='' AND coalesce(m.metadata->>'after_hours_pending','')='' ORDER BY m.created_at DESC LIMIT 1)h ON true
 LEFT JOIN LATERAL(SELECT max(he.handed_at) AS at FROM public.handoff_events he WHERE he.organization_id=p_org AND he.conversation_id=c.id AND he.trigger_type IN('request_human','painel_manual','sistema_sem_resposta') AND he.handed_at>coalesce(h.at,'-infinity'::timestamptz))ho ON true
 LEFT JOIN LATERAL(SELECT min(m.created_at) AS at,(array_agg(left(m.content,1000) ORDER BY m.created_at DESC))[1:20] AS contents,count(*)>20 AS truncated FROM public.messages m WHERE m.organization_id=p_org AND m.conversation_id=c.id AND m.role='contact' AND m.created_at>coalesce(h.at,'-infinity'::timestamptz))u ON true
 LEFT JOIN LATERAL(SELECT m.created_at AS at FROM public.messages m WHERE m.organization_id=p_org AND m.conversation_id=c.id AND m.role='human_agent' AND m.metadata->>'send_failed_at' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.messages ok WHERE ok.organization_id=p_org AND ok.conversation_id=c.id AND ok.role='human_agent' AND ok.evolution_message_id IS NOT NULL AND coalesce(ok.metadata->>'send_failed_at','')='' AND ok.created_at>m.created_at) ORDER BY m.created_at DESC LIMIT 1)f ON true
 WHERE c.organization_id=p_org AND c.contact_id=ANY(p_contacts) AND cardinality(p_contacts)<=100;
$$;

REVOKE ALL ON FUNCTION public.sales_attendance_message_state(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sales_attendance_message_state(uuid,uuid[]) TO service_role;
