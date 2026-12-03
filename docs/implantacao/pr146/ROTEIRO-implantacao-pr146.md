# Roteiro de implantação do PR #146 (tabelas de preço vivas)

Cada fase só começa com autorização do dono e depois de a anterior estar validada. Nunca usar `supabase db push`. Os scripts SQL desta pasta foram ensaiados em Postgres (pglite) com o prompt real de produção lido em 03/12/2026.

## Fatos que definem a ordem

- **Todo merge na `main` reimplanta api, web e worker automaticamente** pelo EasyPanel, através de 3 webhooks do GitHub. Foi assim nos merges do #103, #120 e #122. Por isso **a migração vem antes do merge**.
- O código atual (antes do merge) não usa nenhuma das tabelas novas. Entre a migração e o merge, nada muda para ninguém.
- O código novo, com as chaves `consult_consorcio` e `consult_liberacred` desligadas, não muda o atendimento:
  - as ferramentas nem são registradas;
  - a retomada do Libera Cred segue o caminho antigo, idêntico ao de hoje;
  - só aparecem as telas novas para gestor.
- O agente (prompt e chaves) e as FAQs são lidos do banco a cada mensagem. Uma troca vale a partir da próxima mensagem, sem reiniciar nada.
- `ai_usage_events` tinha 597 linhas em 03/12. A troca da constraint dessa tabela leva milissegundos.

## Fase 1 — Migração (o dono executa no SQL Editor)

1. `0-preverificar-20261203120000.sql` (só leitura): todas as linhas `ok = true`. Se alguma vier `false`, parar.
2. `1-aplicar-20261203120000.sql`: uma transação com `lock_timeout` de 5 s. Ela aplica a migração e grava o registro em `supabase_migrations.schema_migrations` (com o conteúdo integral do arquivo). Qualquer falha desfaz tudo, e rodar duas vezes é recusado.
3. `2-validar-20261203120000.sql` (só leitura): todas as linhas `ok = true`. As validações cobrem:
   - as 5 tabelas, com RLS ligada e sem policy;
   - as 4 funções, com `search_path` fixo e sem acesso de anon/authenticated;
   - o bucket privado;
   - a constraint;
   - as 23 regras, com a FZ25 no plano 110% TOP;
   - as colunas da confirmação de validade do Libera Cred e o aviso da cota reduzida com o percentual;
   - nenhuma tabela Libera Cred ainda;
   - as duas chaves desligadas;
   - o md5 do registro igual ao do arquivo.

## Fase 2 — Merge e deploy

1. Antes do merge:
   - CI do último commit com as 4 verificações aprovadas;
   - PR sem conflitos;
   - nenhum commit depois da revisão final;
   - Fase 1 validada.
2. Merge squash do #146 na `main`, feito por Claude com autorização do dono. Os 3 serviços são reimplantados sozinhos.
3. Conferências pós-deploy, todas só de leitura:
   - API respondendo e CI da `main` verde;
   - menu Tabelas de preço visível para gestor;
   - `2-validar` de novo, com as chaves ainda desligadas;
   - nenhuma falha de envio nova;
   - uma mensagem de teste do celular do dono (número de teste, não o de cliente), respondida normalmente.

## Fase 3 — Verificações de produção, com as chaves desligadas

1. Consórcio:
   - na tela "Testar", cotar as 23 regras e comparar com o site de grupos (bem, prazos, parcela, crédito, aviso de cota reduzida);
   - testar ambíguos ("Factor", "Crosser") e sem regra ("Bros 160", "Tracer 9").
2. Libera Cred:
   - enviar o PDF da tabela e conferir a grade e os alertas;
   - publicar;
   - a tela deve mostrar as três datas (documento 23/09/2026, envio, expiração) e "Vale para a MarIAna até [data do envio + 30 dias]". A validade conta do envio (decisão do dono, 03/12).
   - como a vigência 23/09 tem mais de 30 dias, o botão Publicar só libera depois de o gestor marcar a confirmação "Confirmo que esta ainda é a tabela oficial atual do banco…"; depois de publicar, a tela mostra "Validade confirmada por [nome] em [data e hora]".
   - Com `consult_liberacred` desligada, a MarIAna continua usando o texto antigo do prompt: publicar não muda o atendimento.
3. Teste das respostas da MarIAna no Playground. O Playground monta o prompt a partir do **rascunho** (`agent_configs`) e usa as chaves do rascunho.
   - `P1-playground-consorcio-rascunho.sql`: põe o texto A e liga `consult_consorcio` **só no rascunho**. Ele recusa se a etapa A já estiver no ar. O agente publicado e as FAQs não mudam.
   - Testes previstos: cotação normal, cota reduzida, ambíguo, sem regra, `requer_consultor` (coberto pelos testes automáticos; no site de hoje nenhum bem cai nele).
   - A FAQ antiga da FZ25 continua ativa até o A1 e pode aparecer no Playground. Por isso, o valor da FZ25 (plano TOP) se confere na tela "Testar" e, depois do A1, pelo número de teste.
   - Indisponibilidade do site: baixar temporariamente `price_table_settings.consorcio_max_age_hours` para 1. Fora das primeiras horas depois da coleta das ~08h, a ferramenta responde `indisponivel`. Conferir que a MarIAna não cota e oferece o consultor, e depois voltar a configuração para o valor anterior. Com a chave publicada desligada, nada disso alcança clientes.
   - Depois do ensaio, há dois caminhos: seguir para o A1, que aceita o rascunho já preparado pelo P1; ou rodar `P2-desfazer-playground-rascunho.sql` para devolver o rascunho ao estado de antes.

## Fase 4 — Etapa A: Consórcio no ar

1. Backup: salvar em arquivo (`backup-prompt-mariana-AAAA-MM-DD.json`) o `system_prompt`, o `agent_configs.knowledge.precos_notas`, os dois `tools_config` e a FAQ da FZ25, lidos na hora.
2. `A0-preverificar-consorcio.sql` (só leitura): tudo `ok = true`. Se o md5 do bloco antigo não bater, o prompt mudou depois de 03/12: o A1 tem de ser gerado de novo.
3. `A1-ativar-consorcio.sql`: **uma única transação** faz a troca coordenada das fontes de preço:
   - o bloco "CONSÓRCIO YAMAHA — TABELA VIGENTE" sai do prompt publicado e do rascunho, e entra o texto A ("use a ferramenta");
   - a FAQ antiga da FZ25 é desativada;
   - a chave `consult_consorcio` liga no publicado e no rascunho.

   Não existe instante com preço antigo e ferramenta ao mesmo tempo, nem sem fonte de preço. Qualquer conferência que falhe aborta sem mudar nada. O bloco e a chave do Libera Cred não são tocados.
4. Acompanhamento:
   - testes reais de todos os modelos cadastrados pelo número de teste;
   - as primeiras conversas com cotação: valor igual ao do site, coleta citada, ambíguo perguntado antes, cota reduzida com os dois créditos, consultor quando não há cotação;
   - modelos pedidos sem regra (tela de Consórcio).

## Fase 5 — Etapa B: Libera Cred (só depois de a etapa A estar validada)

Roteiro próprio, com o mesmo formato de troca atômica, preparado depois da validação da etapa A. Até lá, `consult_liberacred` fica desligada.

## Rollback

| O que desfazer | Como | Tempo | Efeito |
|---|---|---|---|
| Só o consórcio (etapa A) | `A2-reverter-consorcio.sql` (uma transação) | imediato, na próxima mensagem | volta o bloco antigo no prompt e no rascunho, a FAQ da FZ25 volta ativa e a chave desliga. Não toca no Libera Cred. |
| Emergência, se o A2 recusar porque o prompt foi editado | `UPDATE public.agents SET tools_config = tools_config \|\| '{"consult_consorcio": false}'::jsonb WHERE id = '3ada5b0a-10b6-45fd-a210-aa42f746cc93';` | imediato | a ferramenta some. O prompt ainda manda usá-la, então a MarIAna não cota consórcio e oferece o consultor. Depois, recolocar o bloco do backup. |
| Só o Libera Cred | desligar `consult_liberacred` (etapa B terá o seu A2) | imediato | o consórcio não é tocado |
| A aplicação inteira | 1) se a etapa A estiver no ar, rodar o **A2** (devolve o bloco antigo e a FAQ; só desligar a chave deixaria a MarIAna sem fonte de consórcio). Se não estiver, conferir as chaves desligadas e, se o P1 foi rodado, rodar o P2. 2) PR de revert do merge do #146 → merge → os 3 serviços reimplantam sozinhos | ~5 min de deploy | volta o código anterior com a tabela antiga do prompt. As tabelas novas ficam no banco, inertes. |
| A migração | `3-reverter-20261203120000.sql`, **só depois** do revert da aplicação (ou se o merge nunca aconteceu) | imediato | o script recusa sozinho se alguma chave estiver ligada ou o texto A estiver no prompt ou no rascunho. Apaga as 5 tabelas (regras e tabelas Libera Cred enviadas), as 4 funções e o registro. A constraint volta à lista antiga só se não houver custo de PDF registrado. O bucket privado fica (o Supabase não apaga arquivos de Storage por SQL); ele é inerte, e a pré-verificação aceita encontrá-lo numa reaplicação futura. |

Conversas em andamento não quebram em nenhum desses passos: o histórico enviado à IA tem só o texto das mensagens, sem as chamadas de ferramenta.
