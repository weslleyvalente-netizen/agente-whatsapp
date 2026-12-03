# Runbook: ativação das tabelas de preço vivas

Contexto: o consórcio passa a vir da coleta diária do site de grupos (ferramenta `consultarConsorcio`) e a tabela Libera Cred passa a ser importada de PDF e publicada pelo dono (ferramenta `consultarLiberaCred`). As duas ferramentas ficam atrás das chaves `consult_consorcio` e `consult_liberacred` em `tools_config`, desligadas por padrão. Este documento é só o roteiro: nada nele foi executado. A ativação é feita em **duas etapas independentes**: primeiro o Consórcio (etapa A), e só depois de validar as cotações reais, o Libera Cred (etapa B). Cada etapa tem o seu próprio rollback, que não mexe na outra.

Regra geral: todo passo que toca a produção (migração, deploy, troca de prompt, mudança de chave) é feito **só depois de autorização do dono**. Nunca usar `supabase db push`.

**Atualização de 03/12/2026 (decisões do dono):** a ordem de implantação, os scripts SQL definitivos (pré-verificação, aplicação, validação e reversão da migração) e a etapa A como troca atômica (`A0`/`A1`/`A2`) estão em `docs/implantacao/pr146/ROTEIRO-implantacao-pr146.md`, que prevalece sobre as seções 1, 2 e "Etapa A" abaixo. O merge na `main` reimplanta os 3 serviços sozinho: a migração vem antes do merge. Decidido: FZ25 no plano 110% TOP; validade do Libera Cred contada do envio da tabela ao CRM (30 dias), com confirmação explícita do gestor ao publicar quando a vigência tem mais de 30 dias no envio ou quando a mesma vigência já foi publicada (reenvio), registrando quem, quando e qual tabela; cota reduzida com o percentual do crédito até a contemplação calculado dos dois créditos do site (não é desconto) e sem parcela pós-contemplação; cota com sinal de parcela reduzida sem o crédito até a contemplação confirmado → `requer_consultor` (sem valores, vai ao consultor).

## 0. Conferências antes da migração (somente leitura)

A migração troca a constraint `ai_usage_events_source_check`. Se já existir no banco algum `source` fora da lista nova, o `ADD CONSTRAINT` falha. Antes de aplicar, rodar no SQL Editor:

```sql
-- origens existentes hoje
SELECT DISTINCT source FROM ai_usage_events ORDER BY 1;

-- constraint atual
SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'ai_usage_events_source_check';

-- origens fora da lista nova (esperado: nenhuma linha)
SELECT DISTINCT source FROM ai_usage_events
WHERE source NOT IN ('playground','trainer','image_description','import_suggestion','task_followup_suggestion','seller_message_suggestion','liberacred_import');
```

Se a última consulta devolver qualquer linha, **não aplicar**: parar e avisar, porque a lista da migração precisa incluir essa origem antes.

## 1. Aplicar a migração (só depois de autorização do dono)

Arquivo: `supabase/migrations/20261203120000_price_tables.sql`. O dono cola o conteúdo no SQL Editor do Supabase **entre uma linha `BEGIN;` no início e uma linha `COMMIT;` no fim** e executa: assim, se qualquer comando falhar (por exemplo, a troca da constraint de `ai_usage_events`), nada fica aplicado pela metade. A troca da constraint confere a tabela `ai_usage_events` inteira e trava escritas nela por alguns instantes; fazer fora do horário de pico. O arquivo pode ser reaplicado (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`), e a semente de regras só entra quando a organização ainda não tem nenhuma regra: rodar de novo não recria regras que o dono apagou.

O que a migração cria:
- 5 tabelas, todas com RLS ligada e sem policy (só a service role da API acessa): `consorcio_model_rules`, `price_table_settings`, `consorcio_unmatched_queries`, `liberacred_tables`, `liberacred_rows` (mais os índices `liberacred_tables_one_published` e `liberacred_tables_org_created`);
- 4 funções: `record_consorcio_unmatched`, `create_liberacred_draft`, `replace_liberacred_draft`, `publish_liberacred_table` (o plano original falava em 2 funções; o arquivo final tem 4);
- o bucket privado `price-table-pdfs` (limite de 20 MB, só `application/pdf`);
- a troca da constraint `ai_usage_events_source_check`, que mantém os valores atuais e soma `liberacred_import`;
- a semente de 23 regras de modelo em `consorcio_model_rules` (só entra se a organização existir e ainda não tiver regras).

Conferência (somente leitura), rodar no SQL Editor depois de aplicar:

```sql
-- 5 tabelas (esperado: 5 linhas)
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('consorcio_model_rules','price_table_settings','consorcio_unmatched_queries','liberacred_tables','liberacred_rows')
ORDER BY 1;

-- RLS ligada nas 5 tabelas (esperado: 5 linhas, todas com relrowsecurity = true)
SELECT relname, relrowsecurity FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relname IN ('consorcio_model_rules','price_table_settings','consorcio_unmatched_queries','liberacred_tables','liberacred_rows')
ORDER BY 1;

-- 4 funções (esperado: 4 linhas)
SELECT proname FROM pg_proc
WHERE pronamespace = 'public'::regnamespace
  AND proname IN ('record_consorcio_unmatched','create_liberacred_draft','replace_liberacred_draft','publish_liberacred_table')
ORDER BY 1;

-- bucket privado (esperado: public = false, 20971520, application/pdf)
SELECT id, public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'price-table-pdfs';

-- constraint de origem do custo de IA (deve conter 'liberacred_import')
SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'ai_usage_events_source_check';

-- semente das regras (esperado: 23)
SELECT count(*) FROM public.consorcio_model_rules;
```

Se a contagem de regras vier 0, a organização não existia no banco onde a migração rodou; a semente foi ignorada de propósito. Se vier menos que 23 numa reaplicação, é porque o dono já tinha apagado regras: a semente não as recria.

## 2. Deploy de API, worker e web (só depois de autorização do dono)

1. **Só depois da migração (seção 1).** Implantar os três serviços (API, worker, web) pelo EasyPanel, a partir do merge autorizado. Na ordem inversa, o menu Tabelas de preço aparece para gestor mas as telas dão erro, e o custo da leitura de PDF não é registrado.
2. Variável de ambiente `CONSORCIO_COLETA_BASE_URL`: lida pela ferramenta de consórcio (`packages/agent-runtime/src/price-tables/coleta-client.ts`). Se não existir, vale o padrão `https://ferramentas.motoetrilha.com.br`. Só definir se o endereço da coleta mudar.
3. Com as chaves ainda desligadas, nada muda para o cliente nem para a equipe:
   - as ferramentas nem são registradas;
   - a mensagem de retomada do Libera Cred (worker) continua no caminho antigo, idêntico ao de hoje; ela só passa a ler a tabela publicada no CRM quando `consult_liberacred` estiver ligada no agente. Em 03/12/2026 a retomada estava desligada na organização (`libera_cred_resumption_enabled = false`);
   - as telas novas aparecem só para gestor, no menu Tabelas de preço.

## 3. Revisão do dono e decisões antes de ativar (só depois de autorização do dono)

Na tela Tabelas de preço:
1. Consórcio: revisar as regras de modelo (a semente é um ponto de partida, o dono confere cada uma), os prazos aceitos e o texto do aviso da cota com parcela reduzida.
   - Conferido em 03/12/2026 contra a coleta do dia: os 23 bens da semente existem no site com esses nomes exatos, todos com vagas e nenhum com parcela reduzida; até 250cc Yamaha usa "110% TOP" (a Neos aparece no site como "NEOS CONNECTED - 110%", sem a palavra TOP), acima de 250cc usa o plano sem TOP, CG 160 Fan → "FACTOR 150 ED" e CG 160 Titan → "FZ15 FAZER ABS", sem TOP.
   - **FZ25 (decidido em 03/12): plano 110% TOP**, como as demais Yamaha até 250cc ("FZ25 FAZER ABS - 110% TOP"). A FAQ antiga da FZ25 (id `1d2f760f-5de8-43e2-bcb6-56e366317a95`, de 30/09, plano sem TOP) é desativada na mesma transação que liga a ferramenta (A1); valores sempre da fonte, nunca fixos no prompt.
   - **Cota reduzida sem crédito confirmado (decidido em 03/12):** se o plano tem sinal de parcela reduzida (tipo de venda "PARCELA REDUZIDA" ou terminado em " PR", "reduzida/redutor/redução" no texto, ou bem no formato "(70% = R$ …)") e o site não traz o crédito até a contemplação (ou traz um valor que não é menor que o cheio), a ferramenta devolve `requer_consultor` sem nenhum valor e a MarIAna encaminha ao consultor. Uma opção nessa situação bloqueia a cotação inteira. Percentual solto no nome ("110% TOP", "FLUO - 70%", "50% - ARGO") não é sinal: é crédito parcial ou majorado. Na coleta de 03/12, os 198 planos com sinal tinham o crédito confirmado e nenhum bem ficou bloqueado.
   - Modelo ambíguo: quando a fala do cliente serve para mais de uma regra ("Factor", "Factor 150", "Crosser", "Fazer", "MT", "CG 160"), a ferramenta devolve `ambiguo` com `modelos_possiveis`, sem valores, e a MarIAna pergunta qual antes de cotar. Use o "Testar" para conferir. Número de modelo dito pelo cliente que a regra não tem ("Tracer 9", "XMAX 250", "Lander 300", "Fan 125") não casa: vira sem regra. Ano ("2025") não conta. A Factor 150 ED não tem mais os apelidos `factor` e `factor 150`, porque "Factor" sozinho serve para ED e DX e agora vira pergunta.
2. Libera Cred: enviar o PDF do banco, conferir a grade, confirmar cada alerta da conferência (corrigido ou "está certo assim") e publicar. Uma tabela também pode ser digitada sem PDF.
   - Antes da primeira leitura de PDF: a leitura pela IA pode levar até ~120 s. Conferir que o proxy na frente da API (EasyPanel) aceita requisições desse tamanho de espera; com um limite menor, a tela mostra erro mesmo com a leitura dando certo.
   - **Validade conta do envio da tabela ao CRM** (decisão do dono em 03/12/2026, porque o Libera Cred muda pouco): do dia do upload do PDF (ou da criação manual), no horário de Brasília, até `organizations.settings.libera_cred_table_max_age_days` dias depois (30). Publicar ou republicar não renova; só um envio novo começa outra contagem. A vigência do documento continua obrigatória: sem vigência ou com data impossível a tabela não vale, e vigência no futuro só vale quando a data chegar. Passado o limite, a MarIAna responde `indisponivel` (não cota, oferece o consultor) e a retomada só traz o aviso. A tela mostra em cada tabela "Vale para a MarIAna até dd/mm/aaaa (30 dias contados do envio da tabela)" ou "Vencida para a MarIAna desde dd/mm/aaaa", também na revisão antes de publicar. Ex.: a tabela de vigência 23/09/2026 enviada em 03/12/2026 vale até 02/01/2027. **Proteções (dono, 03/12):** publicar exige marcar "Confirmo que esta ainda é a tabela oficial atual do banco…" quando a vigência tem mais de 30 dias na data do envio ou quando já houve tabela publicada/arquivada do mesmo programa com a mesma vigência (reenvio do mesmo PDF não renova em silêncio). A confirmação fica gravada na tabela (`validity_confirmed_by`, `validity_confirmed_at`, `validity_confirmation` com motivos, vigência, envio, validade e nome de quem confirmou) e aparece na tela e no histórico, junto das três datas (documento, envio, expiração). O mesmo limite vale para a MarIAna, para a retomada do Libera Cred e para o aviso da tela.
   - Para tirar uma tabela do ar sem pôr outra no lugar, usar "Arquivar" em Tabelas vigentes: a MarIAna para de cotar por ela.

## 4. Teste no Playground (antes de cada etapa)

O Playground é só leitura e seguro. O rascunho do agente no editor ficou defasado em relação à produção (última publicação pelo editor em 13/10; o prompt de produção foi editado direto depois). Por isso, antes de testar:

1. Basear o rascunho numa cópia do prompt de produção **atual**: usar o arquivo de backup da etapa ou ler o prompt direto da produção (leitura apenas).
2. No rascunho, aplicar só a troca da etapa que vai ser testada (A ou B), com o texto exato dela.
3. Ligar só a chave da etapa (`consult_consorcio` na A, `consult_liberacred` na B) **somente na configuração em rascunho, nunca na publicada**.
4. **Nunca publicar o rascunho pelo editor.** A troca em produção é sempre a edição direta, com backup, descrita em cada etapa.

Testes da etapa A (consórcio):
- "CG 160 Titan em 60x": cota pela `consultarConsorcio` e cita a coleta;
- "quero a Factor 150": pergunta se é ED ou DX antes de dar valores;
- "imóvel de 300 mil": se vier cota com parcela reduzida, diz o crédito até a contemplação e que o cheio só vale depois de contemplado, repassando o aviso;
- "Bros 160": sem regra, oferece o consultor e não cota;
- "Tracer 9" e "XMAX 250" (versões que não têm regra): sem regra, nunca a cotação da Tracer 7 ou da XMAX 300;
- "FZ25": confere se o valor dito é o do plano decidido na seção 3.

Testes da etapa B (Libera Cred), com a tabela publicada e dentro da validade:
- "Libera Cred da FZ25": vem do `consultarLiberaCred` e cita a data da tabela;
- "Libera Cred da Factor 150", com Factor 150 e Factor 150 DX na tabela: pergunta qual antes de dar valores;
- com a tabela vencida (ex.: no rascunho, limite baixo): não cota e oferece o consultor.
- "Libera Cred da Lander 300" (modelo que não está na tabela): não cota pela Lander, confere a lista ou oferece o consultor.

## Etapa A — Consórcio (SUBSTITUÍDA: usar os scripts A0, A1 e A2 de docs/implantacao/pr146; os passos abaixo ficam só como referência do que eles fazem)

### Passo 1 (referência). Backup
Salvar, no arquivo `backup-prompt-mariana-AAAA-MM-DD.txt` (data do dia), o `system_prompt` atual do agente, o `agent_configs.knowledge.precos_notas` atual, o `tools_config` atual e a FAQ da FZ25 (`id`, `question`, `answer`, `is_active`):

```sql
SELECT id, name, is_active FROM public.agents WHERE organization_id = 'cf01d00d-77f9-42bf-afd7-f22819f201c8';
SELECT id, tools_config, system_prompt FROM public.agents WHERE id = '<ID_DO_AGENTE>';
SELECT id, question, answer, is_active FROM public.knowledge_faqs WHERE id = '1d2f760f-5de8-43e2-bcb6-56e366317a95';
```

### Passo 2 (referência, feito pelo script A1). Troca do texto do consórcio no prompt
Nos dois lugares (prompt de produção e `agent_configs.knowledge.precos_notas`), em `# Preços`: sai o bloco que começa na linha `CONSÓRCIO YAMAHA — TABELA VIGENTE` e vai até a linha `Consórcio: usar somente valores da linha correta…`, inclusive. No lugar entra o texto A (seção "Textos novos"). O bloco do Libera Cred **fica como está** nesta etapa.

### Passo 3 (referência, feito pelo script A1). FAQ da FZ25
A FAQ `1d2f760f-…` manda "usar exclusivamente estes valores" de 30/09 e brigaria com a ferramenta. Desativar (reversível):

```sql
UPDATE public.knowledge_faqs SET is_active = false
WHERE id = '1d2f760f-5de8-43e2-bcb6-56e366317a95'
RETURNING id, is_active;
```

### Passo 4 (referência, feito pelo script A1). Ligar só a chave do consórcio
Direto na linha do agente publicado (`public.agents.tools_config`, que é o que a MarIAna lê), nunca pela seção Ferramentas do editor: o editor só mexe no rascunho (`agent_configs.tools_config`) e publicar pelo editor recompila o prompt a partir do rascunho defasado (seção 4).

```sql
UPDATE public.agents
SET tools_config = tools_config || '{"consult_consorcio":true}'::jsonb
WHERE id = '<ID_DO_AGENTE>'
RETURNING id, tools_config->'consult_consorcio' AS consorcio, tools_config->'consult_liberacred' AS liberacred;
```

Vale a partir da próxima mensagem (o agente é lido do banco a cada mensagem; não precisa reiniciar).

### Passo 5. Acompanhar
As 10 primeiras conversas com cotação de consórcio: valor citado bate com a ferramenta e com o site, coleta citada, ambíguos perguntados antes de cotar, aviso da cota reduzida repassado com os dois créditos, consultor oferecido nos casos sem cotação. Olhar também os modelos pedidos sem regra (tela de Consórcio) para o dono criar as regras que faltam.

### Rollback A (desfaz só o consórcio; o Libera Cred não é tocado). Usar o script A2, que faz os 3 passos abaixo numa transação
1. Desligar a chave:
   ```sql
   UPDATE public.agents
   SET tools_config = tools_config || '{"consult_consorcio":false}'::jsonb
   WHERE id = '<ID_DO_AGENTE>'
   RETURNING id, tools_config->'consult_consorcio' AS consorcio;
   ```
   Já resolve na próxima mensagem: a ferramenta some. Os passos 2 e 3 devolvem a tabela antiga ao prompt.
2. Recolocar o bloco `CONSÓRCIO YAMAHA — TABELA VIGENTE…` do backup do passo 1 no lugar do texto A, no prompt e em `precos_notas`.
3. Reativar a FAQ: `UPDATE public.knowledge_faqs SET is_active = true WHERE id = '1d2f760f-5de8-43e2-bcb6-56e366317a95' RETURNING id, is_active;`

## Etapa B — Libera Cred (só depois de a etapa A estar validada; cada passo com autorização)

### B0. Pré-requisito
Na tela, a tabela publicada mostra "Vale para a MarIAna até …" (não "Vencida"). Se estiver vencida, enviar e publicar a tabela de novo (a validade conta do envio).

### B1. Backup
Novo arquivo `backup-prompt-mariana-AAAA-MM-DD.txt` com o `system_prompt`, os campos de `agent_configs.knowledge` que contêm as frases da B2 e o `tools_config` atuais (mesmas consultas da A1).

### B2. Troca do texto do Libera Cred no prompt
Nos dois lugares (prompt de produção e o campo correspondente em `agent_configs.knowledge`; procurar pelo texto):
1. Em `# Preços`: sai o bloco que começa na linha `LIBERACRED — TABELA OFICIAL` e vai até a última linha antes do bloco do consórcio (a linha que começa com `Planos: 6x forma 50% entrada…`, inclusive). No lugar entra o texto B.
2. Na seção "LiberaCred — funcionamento e planos", o trecho `(valores sempre na Base de Conhecimento — tabela "Libera Cred 23/09/2026"; nunca copiar, estimar ou recalcular aqui nem pelo preço do catálogo)` vira `(valores sempre pela ferramenta consultarLiberaCred; nunca copiar, estimar ou recalcular aqui nem pelo preço do catálogo)`.
3. No "PLAYBOOK LIBERACRED", `Valores: somente Base de Conhecimento, tabela Libera Cred 23/09/2026.` vira `Valores: somente pela ferramenta consultarLiberaCred.`

### B3. Ligar só a chave do Libera Cred

```sql
UPDATE public.agents
SET tools_config = tools_config || '{"consult_liberacred":true}'::jsonb
WHERE id = '<ID_DO_AGENTE>'
RETURNING id, tools_config->'consult_consorcio' AS consorcio, tools_config->'consult_liberacred' AS liberacred;
```

Com esta chave ligada, a retomada do Libera Cred (se um dia for ligada na organização) também passa a usar a tabela publicada, com a mesma validade.

### B4. Acompanhar
As 10 primeiras conversas com Libera Cred: valor citado bate com a tabela publicada, data da tabela citada, modelo ambíguo perguntado antes, consultor oferecido quando `indisponivel`.

### Rollback B (desfaz só o Libera Cred; o consórcio não é tocado)
1. Desligar a chave:
   ```sql
   UPDATE public.agents
   SET tools_config = tools_config || '{"consult_liberacred":false}'::jsonb
   WHERE id = '<ID_DO_AGENTE>'
   RETURNING id, tools_config->'consult_liberacred' AS liberacred;
   ```
2. Recolocar, do backup B1, o bloco `LIBERACRED — TABELA OFICIAL…` e as duas frases da B2 no prompt e em `agent_configs.knowledge`.

## Textos novos (exatos, para colar; o dono aprova antes)

Texto A (etapa A, no lugar do bloco do consórcio):

```text
CONSÓRCIO — USO DA FERRAMENTA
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
Use os campos terminados em _fmt para falar valores.
```

Texto B (etapa B, no lugar do bloco do Libera Cred):

```text
LIBERA CRED — USO DA FERRAMENTA
Libera Cred: sempre use a ferramenta consultarLiberaCred; nunca cote de memória, de tabela antiga ou do histórico da conversa.
Nunca informe um valor que a ferramenta não devolveu e nunca calcule parcela por conta própria.
Cite sempre a data da tabela devolvida pela ferramenta e respeite as condicoes do programa.
Se o status for ambiguo, não cote: pergunte ao cliente qual dos modelos_possiveis ele quer e consulte de novo com o escolhido.
Com modelo_nao_encontrado: confira modelos_disponiveis e consulte de novo com o nome exato; se não estiver na lista, ofereça o consultor.
Se o status for indisponivel (sem tabela publicada ou tabela vencida), não cote: diga que vai confirmar os valores atualizados e ofereça o consultor.
Use os campos terminados em _fmt para falar valores.
```

Status conferidos no código: o consórcio devolve `ok`, `ok_multi`, `ambiguo` (com `modelos_possiveis`), `sem_regra`, `bem_sem_vagas`, `requer_consultor` (com `motivo: "cota_reduzida_sem_credito_confirmado"`, sem valores) e `indisponivel` (com prazo pedido, o `ok` traz `prazo_solicitado_disponivel`). O Libera Cred devolve `ok`, `ambiguo` (com `modelos_possiveis`), `modelo_nao_encontrado` (com `modelos_disponiveis`, só de tabelas dentro da validade) e `indisponivel` (com `motivo: "tabela_vencida"` quando há tabela mas nenhuma vale). O `reajuste` vale `"IPCA"` ou nulo. Na cota reduzida, os itens trazem só `credito_ate_contemplacao(_fmt)`, `credito_cheio(_fmt)` e `percentual_ate_contemplacao(_fmt)` (ex.: 70%, calculado dos dois créditos) (não há campo genérico `valor_credito`), e o aviso fica em `parcela_reduzida_ate_contemplacao.aviso`.

## Rollback total
Fazer o Rollback B e depois o Rollback A (ou só um deles); para a etapa A, usar o `A2-reverter-consorcio.sql`. Para voltar também o código e a migração, seguir a tabela de rollback de `docs/implantacao/pr146/ROTEIRO-implantacao-pr146.md` (A2 antes do revert do merge; `3-reverter` só depois do revert). Conversas em andamento não quebram, porque o histórico enviado à IA tem só o texto das mensagens, sem as chamadas de ferramenta.
