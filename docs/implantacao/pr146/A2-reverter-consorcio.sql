-- ROLLBACK DA ETAPA A — desliga só o consórcio e devolve a tabela antiga (PR #146). Imediato; não mexe no Libera Cred.
-- Agente 3ada5b0a-10b6-45fd-a210-aa42f746cc93 (MarIAna), organização cf01d00d-77f9-42bf-afd7-f22819f201c8. Bloco antigo: md5 302b2589e11b7859856545ab5e1c4798 (1245 caracteres, lido da produção
-- em 03/12/2026, idêntico no prompt publicado e em agent_configs.knowledge.precos_notas). Texto A: md5 e26f82fcf4495caa3b199348904677de.
-- Uma transação só e conferências antes e depois: se qualquer uma falhar, a transação aborta e NADA muda.
-- Não mexe no Libera Cred (bloco LIBERACRED, chave consult_liberacred), em rodízio, vendedores ou webhooks.
-- Numa única troca atômica: texto A sai e o bloco antigo volta (prompt publicado e rascunho), a FAQ da FZ25 volta a ficar
-- ativa e a chave consult_consorcio desliga (publicado e rascunho). Vale a partir da próxima mensagem.
-- Atenção: a tabela antiga é a de 30/09–03/12 (valores podem estar desatualizados); é o estado de antes da etapa A.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $reverter$
DECLARE
  c_agente constant uuid := '3ada5b0a-10b6-45fd-a210-aa42f746cc93';
  c_org constant uuid := 'cf01d00d-77f9-42bf-afd7-f22819f201c8';
  c_faq constant uuid := '1d2f760f-5de8-43e2-bcb6-56e366317a95';
  c_antigo constant text := $bloco_antigo$CONSÓRCIO YAMAHA — TABELA VIGENTE
Se houver FAQ específico do modelo, ele tem prioridade.
Factor 150 ED — 35x 823,61 | 48x 620,03 | 60x 511,28 | 68x 466,41 | 80x 403,44
Factor 150 DX — 35x 845,26 | 48x 636,33 | 60x 524,73 | 68x 478,67 | 80x 414,05
Aerox — 35x 836,65 | 48x 629,85 | 60x 519,38 | 68x 473,80 | 80x 409,83
Neos — 35x 861,43 | 48x 648,50 | 60x 534,77 | 68x 487,83 | 80x 421,97
TTR 230 — 35x 897,36 | 48x 675,55 | 60x 557,07 | 68x 508,18 | 80x 439,57
FZ15 — 35x 938,39 | 48x 706,44 | 60x 582,54 | 68x 531,41 | 80x 459,66
Crosser S — 36x 929,94 | 47x 727,87 | 60x 586,38 | 72x 501,79
NMAX — 36x 933,17 | 47x 730,40 | 60x 588,42 | 72x 503,53
R15 — 36x 937,51 | 47x 733,79 | 60x 591,15 | 72x 505,87
Crosser Z — 36x 937,60 | 47x 733,87 | 60x 591,21 | 72x 505,92

Lander — 36x 1.155,89 | 47x 904,72 | 60x 728,86 | 72x 623,71
MT-03 — 36x 1.248,47 | 47x 977,19 | 60x 787,24 | 72x 673,67
R3 — 36x 1.353,49 | 47x 1.059,39 | 60x 853,46 | 72x 730,33
XMAX 300 — 36x 1.380,83 | 47x 1.080,79 | 60x 870,69 | 72x 745,08
MT-07 — 65x 1.156,32
Tracer 7 — 65x 1.251,03
Ténéré 700 — 65x 1.403,94
Consórcio: usar somente valores da linha correta. Não misturar modelos/modalidades. Menor parcela: responder a menor disponível. Se pedir opções, listar todas.$bloco_antigo$;
  c_novo constant text := $texto_a$CONSÓRCIO — USO DA FERRAMENTA
Consórcio: sempre use a ferramenta consultarConsorcio; nunca cote de memória, de tabela antiga, de FAQ antiga ou do histórico da conversa.
Nunca informe um valor que a ferramenta não devolveu e nunca calcule parcela por conta própria.
Cite sempre a coleta devolvida pela ferramenta.
Se o status for ambiguo, não cote: pergunte ao cliente qual dos modelos_possiveis ele quer e consulte de novo com o escolhido.
Se o status for sem_regra, bem_sem_vagas ou indisponivel, não cote: diga que vai confirmar e ofereça o consultor.
Se o status for requer_consultor, não informe nenhum valor (nem parcela nem crédito): diga que esse plano precisa ser confirmado por um consultor e encaminhe com requestHuman.
Cota com parcela reduzida (parcela_reduzida_ate_contemplacao): explique de forma comercial, natural e objetiva, com base no aviso e sem mudar nenhum valor nem percentual. Diga sempre, juntos: a parcela (parcela_fmt) é reduzida só até a contemplação; até ser contemplado o crédito é credito_ate_contemplacao_fmt, que corresponde a percentual_ate_contemplacao_fmt do crédito cheio (credito_cheio_fmt); e o crédito cheio só vale depois de contemplado. O percentual é a parte do crédito considerada até a contemplação, nunca desconto; não confunda com crédito parcial nem com 110% TOP. Nunca apresente o crédito cheio como disponível antes da contemplação.
Nunca calcule, estime nem informe a parcela depois da contemplação: diga que o consultor explica as condições dessa fase.
Se prazo_solicitado_disponivel vier false, diga que o prazo pedido não está disponível e mostre o mais próximo.
Não cite grupo nem vagas, a menos que o cliente pergunte.
Se o campo reajuste for IPCA, avise o cliente do reajuste.
Use os campos terminados em _fmt para falar valores.$texto_a$;
  v_sp text;
  v_notas text;
  v_n int;
BEGIN
  SELECT system_prompt INTO v_sp FROM public.agents WHERE id = c_agente FOR UPDATE;
  SELECT knowledge->>'precos_notas' INTO v_notas FROM public.agent_configs WHERE agent_id = c_agente FOR UPDATE;
  IF v_sp IS NULL OR ((length(v_sp) - length(replace(v_sp, c_novo, ''))) / length(c_novo)) <> 1 THEN
    RAISE EXCEPTION 'Texto A não aparece exatamente 1 vez no prompt publicado (foi editado?): nada foi alterado. Desligue só a chave (passo de emergência do roteiro).';
  END IF;
  IF v_notas IS NULL OR ((length(v_notas) - length(replace(v_notas, c_novo, ''))) / length(c_novo)) <> 1 THEN
    RAISE EXCEPTION 'Texto A não aparece exatamente 1 vez em precos_notas: nada foi alterado';
  END IF;

  UPDATE public.agents
  SET system_prompt = replace(v_sp, c_novo, c_antigo),
      tools_config = coalesce(tools_config, '{}'::jsonb) || '{"consult_consorcio": false}'::jsonb
  WHERE id = c_agente;
  UPDATE public.agent_configs
  SET knowledge = jsonb_set(knowledge, '{precos_notas}', to_jsonb(replace(v_notas, c_novo, c_antigo))),
      tools_config = coalesce(tools_config, '{}'::jsonb) || '{"consult_consorcio": false}'::jsonb
  WHERE agent_id = c_agente;
  UPDATE public.knowledge_faqs SET is_active = true WHERE id = c_faq;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'FAQ da FZ25 não foi reativada (% linhas; foi apagada?): desfeito. Desligue só a chave (passo de emergência do roteiro).', v_n;
  END IF;

  SELECT system_prompt INTO v_sp FROM public.agents WHERE id = c_agente;
  SELECT knowledge->>'precos_notas' INTO v_notas FROM public.agent_configs WHERE agent_id = c_agente;
  IF ((length(v_sp) - length(replace(v_sp, c_antigo, ''))) / length(c_antigo)) <> 1 OR strpos(v_sp, 'CONSÓRCIO — USO DA FERRAMENTA') > 0 THEN
    RAISE EXCEPTION 'Conferência falhou no prompt publicado: desfeito';
  END IF;
  IF ((length(v_notas) - length(replace(v_notas, c_antigo, ''))) / length(c_antigo)) <> 1 OR strpos(v_notas, 'CONSÓRCIO — USO DA FERRAMENTA') > 0 THEN
    RAISE EXCEPTION 'Conferência falhou em precos_notas: desfeito';
  END IF;
  RAISE NOTICE 'Etapa A revertida: bloco antigo de volta, FAQ da FZ25 ativa, consult_consorcio desligada.';
END
$reverter$;
COMMIT;

select tools_config->'consult_consorcio' as consorcio, tools_config->'consult_liberacred' as liberacred,
       strpos(system_prompt, 'CONSÓRCIO YAMAHA — TABELA VIGENTE') > 0 as bloco_antigo_no_prompt,
       (select is_active from public.knowledge_faqs where id = '1d2f760f-5de8-43e2-bcb6-56e366317a95') as faq_fz25_ativa
from public.agents where id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93';
