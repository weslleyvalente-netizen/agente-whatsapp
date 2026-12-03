# Runbook: ativação das tabelas de preço vivas

Contexto: o consórcio passa a vir da coleta diária do site de grupos (ferramenta `consultarConsorcio`) e a tabela Libera Cred passa a ser importada de PDF e publicada pelo dono (ferramenta `consultarLiberaCred`). As duas ferramentas ficam atrás das chaves `consult_consorcio` e `consult_liberacred` em `tools_config`, desligadas por padrão. Este documento é só o roteiro: nada nele foi executado.

Regra geral: todo passo que toca a produção (migração, deploy, troca de prompt, mudança de chave) é feito **só depois de autorização do dono**. Nunca usar `supabase db push`.

## 1. Aplicar a migração (só depois de autorização do dono)

Arquivo: `supabase/migrations/20261203120000_price_tables.sql`. O dono cola o conteúdo no SQL Editor do Supabase e executa. O arquivo é idempotente (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`).

O que a migração cria:
- 5 tabelas, todas com RLS ligada e sem policy (só a service role da API acessa): `consorcio_model_rules`, `price_table_settings`, `consorcio_unmatched_queries`, `liberacred_tables`, `liberacred_rows` (mais os índices `liberacred_tables_one_published` e `liberacred_tables_org_created`);
- 4 funções: `record_consorcio_unmatched`, `create_liberacred_draft`, `replace_liberacred_draft`, `publish_liberacred_table` (o plano original falava em 2 funções; o arquivo final tem 4);
- o bucket privado `price-table-pdfs` (limite de 20 MB, só `application/pdf`);
- a troca da constraint `ai_usage_events_source_check`, que mantém os valores atuais e soma `liberacred_import`;
- a semente de 23 regras de modelo em `consorcio_model_rules` (só entra se a organização existir).

Conferência (somente leitura), rodar no SQL Editor depois de aplicar:

```sql
-- 5 tabelas (esperado: 5 linhas)
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('consorcio_model_rules','price_table_settings','consorcio_unmatched_queries','liberacred_tables','liberacred_rows')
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

Se a contagem de regras vier 0, a organização não existia no banco onde a migração rodou; a semente foi ignorada de propósito.

## 2. Deploy de API, worker e web (só depois de autorização do dono)

1. Implantar os três serviços (API, worker, web) pelo EasyPanel, a partir do merge autorizado.
2. Variável de ambiente `CONSORCIO_COLETA_BASE_URL`: lida pela ferramenta de consórcio (`packages/agent-runtime/src/price-tables/coleta-client.ts`). Se não existir, vale o padrão `https://ferramentas.motoetrilha.com.br`. Só definir se o endereço da coleta mudar.
3. Com as chaves ainda desligadas, nada muda para o cliente: as ferramentas nem são registradas.

## 3. Revisão do dono e primeira tabela Libera Cred (só depois de autorização do dono)

Na tela Tabelas de preço:
1. Consórcio: revisar as regras de modelo (a semente é um ponto de partida, o dono confere cada uma), os prazos aceitos e o texto do aviso da cota com parcela reduzida.
2. Libera Cred: enviar o PDF do banco, conferir a grade, confirmar cada alerta da conferência (corrigido ou "está certo assim") e publicar a primeira tabela. Uma tabela também pode ser digitada sem PDF.

## 4. Teste no Playground

O Playground é só leitura e seguro. O rascunho do agente no editor ficou defasado em relação à produção (última publicação pelo editor em 13/10; o prompt de produção foi editado direto depois). Por isso, antes de testar:

1. Basear o rascunho numa cópia do prompt de produção **atual**: usar o arquivo de backup da seção 5 ou ler o prompt direto da produção (leitura apenas). Se for fazer o backup agora, ele precisa de autorização do dono, como na seção 5.
2. No rascunho, aplicar também a troca da seção 6 (mesmos blocos, texto da seção 7), em `# Preços` e em `agent_configs.knowledge.precos_notas` do rascunho.
3. Ligar `consult_consorcio` e `consult_liberacred` **somente na configuração em rascunho, nunca na publicada**.
4. **Nunca publicar o rascunho pelo editor.** A troca em produção continua sendo a edição direta, com backup, das seções 5 e 6.
5. O teste "Libera Cred da FZ25" exige a tabela publicada na seção 3.

Testar:
- "CG 160 Titan em 60x": deve cotar pelo `consultarConsorcio` e citar a coleta;
- "carro de 38 mil": conferir se o retorno é coerente (cotação, `ok_multi` ou oferta do consultor);
- "Libera Cred da FZ25": deve vir do `consultarLiberaCred`, citando a data da tabela;
- "Bros 160": modelo sem regra, deve oferecer o consultor e não cotar.

Só depois de o teste passar com o texto novo no rascunho é que se fazem as seções 5 a 8 em produção, cada uma com autorização do dono.

Se algo estranho aparecer, voltar à seção 3 (regras e tabela) antes de seguir.

## 5. Backup do prompt de produção (só depois de autorização do dono)

Salvar o prompt atual do agente em arquivo, no padrão `backup-prompt-mariana-AAAA-MM-DD.txt` (data do dia). Este arquivo é o ponto de retorno do rollback (seção 9).

## 6. Troca do texto no prompt (só depois de autorização do dono)

Fazer a mesma troca em dois lugares: no prompt de produção e em `agent_configs.knowledge.precos_notas` (para uma publicação futura pelo editor não trazer a tabela de volta).

Em `# Preços`, sai tudo desde a linha que começa em `LIBERACRED — TABELA OFICIAL` e tudo desde a linha que começa em `CONSÓRCIO YAMAHA — TABELA VIGENTE`, até a linha `Consórcio: usar somente valores da linha correta…` inclusive. No lugar entra o texto da seção 7, o dono aprova antes.

## 7. Texto novo (exato, para colar)

```text
CONSÓRCIO E LIBERA CRED — USO DAS FERRAMENTAS
Consórcio: sempre use a ferramenta consultarConsorcio; nunca cote de memória.
Libera Cred: sempre use a ferramenta consultarLiberaCred; nunca cote de memória.
Nunca informe um valor que a ferramenta não devolveu e nunca calcule parcela por conta própria.
Cite sempre a coleta (consórcio) ou a data da tabela (Libera Cred) devolvida pela ferramenta.
Se vier parcela_reduzida_ate_contemplacao, repasse o campo aviso exatamente como veio, sem alterar.
Se o status for sem_regra, bem_sem_vagas, indisponivel ou modelo_fora_do_programa, não cote: diga que vai confirmar e ofereça o consultor.
Não cite grupo nem vagas, a menos que o cliente pergunte.
Se o campo reajuste for IPCA, avise o cliente do reajuste.
Use os campos terminados em _fmt para falar valores.
```

Nomes de status conferidos no código: consórcio devolve `ok`, `ok_multi`, `sem_regra`, `bem_sem_vagas` e `indisponivel`; Libera Cred devolve `ok`, `modelo_fora_do_programa` e `indisponivel`. O `reajuste` vale `"IPCA"` ou nulo. O aviso fica em `parcela_reduzida_ate_contemplacao.aviso`.

## 8. Ligar as chaves (só depois de autorização do dono)

1. No agente publicado, ligar `consult_consorcio` e `consult_liberacred` em `tools_config` (seção Ferramentas do editor), só depois da troca do texto (seção 6).
2. Acompanhar as 10 primeiras conversas com cotação: valor citado bate com a ferramenta, coleta ou data citada, aviso da cota reduzida repassado, consultor oferecido nos casos sem cotação.
3. Olhar também os modelos pedidos sem regra (`consorcio_unmatched_queries`, visíveis na tela de Consórcio) para o dono criar as regras que faltam.

## 9. Rollback (só depois de autorização do dono)

1. Desligar `consult_consorcio` e `consult_liberacred` em `tools_config`.
2. Restaurar o prompt do arquivo de backup da seção 5 e o `agent_configs.knowledge.precos_notas` original.
3. A migração fica no banco (as tabelas novas não afetam o resto); não há nada a desfazer nela.
