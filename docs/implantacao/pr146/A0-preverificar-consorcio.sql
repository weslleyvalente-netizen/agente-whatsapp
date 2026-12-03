-- PRÉ-VERIFICAÇÃO DA ETAPA A (PR #146). SOMENTE LEITURA: rodar logo antes do A1. Esperado: todas as linhas com ok = true.
select * from (values
 ('migracao_aplicada',        to_regclass('public.consorcio_model_rules') is not null, ''),
 ('regras_ativas',            (select count(*) from public.consorcio_model_rules where organization_id = 'cf01d00d-77f9-42bf-afd7-f22819f201c8' and ativo) > 0, ''),
 ('fz25_no_110_top',          exists(select 1 from public.consorcio_model_rules where organization_id = 'cf01d00d-77f9-42bf-afd7-f22819f201c8' and label = 'FZ25 Fazer'
                                and site_bem = 'FZ25 FAZER ABS - 110% TOP' and ativo), 'decisão do dono 03/12'),
 ('bloco_antigo_1x_prompt',   (select (length(system_prompt) - length(replace(system_prompt, 'CONSÓRCIO YAMAHA — TABELA VIGENTE', ''))) / length('CONSÓRCIO YAMAHA — TABELA VIGENTE') = 1
                                from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), ''),
 ('bloco_antigo_md5_prompt',  (select md5(substr(system_prompt, strpos(system_prompt, 'CONSÓRCIO YAMAHA — TABELA VIGENTE'), 1245)) = '302b2589e11b7859856545ab5e1c4798'
                                from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), 'se false, o prompt mudou depois de 03/12: regenerar o A1'),
 ('rascunho_antigo_ou_p1',    (select md5(substr(knowledge->>'precos_notas', strpos(knowledge->>'precos_notas', 'CONSÓRCIO YAMAHA — TABELA VIGENTE'), 1245)) = '302b2589e11b7859856545ab5e1c4798'
                                   or (strpos(knowledge->>'precos_notas', 'CONSÓRCIO YAMAHA — TABELA VIGENTE') = 0
                                       and strpos(knowledge->>'precos_notas', 'CONSÓRCIO — USO DA FERRAMENTA') > 0)
                                from public.agent_configs where agent_id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), 'bloco antigo, ou texto A já posto pelo P1'),
 ('bloco_libera_no_prompt',   (select strpos(system_prompt, 'LIBERACRED — TABELA OFICIAL') > 0 from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), 'a etapa A não toca no Libera Cred'),
 ('faq_fz25_ativa',           exists(select 1 from public.knowledge_faqs where id = '1d2f760f-5de8-43e2-bcb6-56e366317a95' and is_active), ''),
 ('chave_consorcio_desligada', (select coalesce(tools_config->>'consult_consorcio','false') <> 'true' from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), ''),
 ('chave_liberacred_desligada', (select coalesce(tools_config->>'consult_liberacred','false') <> 'true' from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93'), '')
) v(verificacao, ok, obs)
union all select 'informativo: outras FAQs ativas com R$', true,
  (select count(*)::text from public.knowledge_faqs where organization_id = 'cf01d00d-77f9-42bf-afd7-f22819f201c8' and is_active and id <> '1d2f760f-5de8-43e2-bcb6-56e366317a95' and answer ~ 'R\$ ?[0-9]');
