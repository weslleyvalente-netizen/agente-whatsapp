# Carta contemplada Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Entregar piloto desligado por padrão, três grupos de atendimento e ações fixas por modalidade, com retorno atômico e auditável.

**Architecture:** Reutilizar negócios, chat, calendário e controle de acesso. Uma RPC registra ação/etapa/próximo retorno em transação, com chave de idempotência; outra lê estado de mensagens dos contatos. A fila é derivada e não move estágios comerciais.

**Tech Stack:** TypeScript, Fastify, React/Next.js, Supabase Postgres, Vitest/PGlite.

**Spec:** docs/superpowers/specs/2026-11-29-fila-atendimento-design.md (aprovado em 28/11: “Bora seguir”).

## Global Constraints

- Sem push na main, deploy, alteração de dados de clientes ou ativação em produção.
- Fila única para os cinco funis; flag sales_attendance_pilot_enabled, false por padrão.
- Três grupos: Novos para atender, Preciso responder, Retomar hoje. Agendados/carteira acessíveis fora das colunas.
- Ações manuais não são prova de entrega. Assumir não é atendimento. Não expirar pergunta em 24h.
- Evidência obrigatória; idempotência, isolamento por organização/vendedor e calendário comercial.

## Review Focus

- Mensagem curta substantiva, áudio desconhecido e cortesia composta não devem ser confundidos: Task 1.
- Resposta pendente ou falha não encerra espera, inclusive entre conversas do mesmo contato: Tasks 1/2.
- Retry e falha ao gravar evento não deixam proposta sem retorno: Task 2.
- Pergunta em negócio congelado prevalece sem descongelar ou disparar mensagem: Tasks 1/3.
- Contato com negócios de modalidades diferentes não perde obrigações nem recebe ação no negócio errado: Tasks 1/3.

### Task 1: Políticas puras

**Files:** packages/shared/src/sales-attendance.ts, sales-attendance.test.ts, index.ts, types/organization.ts.
**Interfaces:** AttendanceSalesAction = estágio válido do funil selecionado | schedule; classifyAttendanceWork(input, now) -> {group: new | reply | followup | null; reason; since}; suggestAttendanceReturn(now, calendar) -> ISO instant; buildAttendanceWork(rows, now) deduplica contato e mantém negócios relacionados.
- [x] Escrever e observar falhas para pergunta >24h, envio falho, cortesia, congelamento, prazo, duplicidade e próximo dia útil/feriado.
- [x] Implementar política, rótulos/ações por etapa e exportar contratos.
- [x] Rodar pnpm --filter @aula-agente/shared test; esperado sem falhas.

### Task 2: Registro atômico e API

**Files:** supabase/migrations/<CLI-generated>_sales_attendance_pilot.sql; packages/database/src/queries/sales-attendance.ts, index.ts; packages/database/src/sql/sales-attendance.test.ts; apps/api/src/routes/opportunities/sales-attendance.ts, sales-attendance.test.ts; apps/api/src/routes/opportunities/index.ts.
**Interfaces:** record_sales_attendance_action(org, opportunity, actor, request, action, return_at) -> opportunity JSON; sales_attendance_message_state(org, contact_ids) -> conversation message context. GET /organizations/:organizationId/sales-attendance returns visible cards/settings; POST /opportunities/:opportunityId/sales-attendance-action validates access, flag, action and return time.
- [x] Escrever testes SQL de rollback, retry, acesso, modalidade, não regressão, mensagem confirmada e schema/API inválidos; executar para observar falhas.
- [x] Implementar migração aditiva, wrappers, leitura paginada e rotas. Retorno guarda data/hora no registro de ação e no negócio a data comercial, sem criar tarefas redundantes. Validação de calendário no servidor.
- [x] Rodar testes de banco/API e typecheck; esperado sem falhas.

### Task 3: Fila e ações visíveis

**Files:** apps/web/src/components/opportunities/sales-attendance-board.tsx, sales-attendance-actions.tsx; apps/web/src/components/inbox/chat-panel.tsx; apps/web/src/components/opportunities/opportunity-detail-dialog.tsx; apps/web/src/app/(dashboard)/opportunities/page.tsx; settings/page.tsx; apps/api/src/routes/organization/index.ts (localizar schema real).
**Interfaces:** ChatPanel recebe composerActions?: ReactNode; barra usa POST da Task 2 com request_id persistente até sucesso. Fila usa GET e buildAttendanceWork, sem drag. Piloto selecionável, mantém etapas comerciais e acesso à carteira.
- [x] Testar render real dos três grupos, negócios relacionados, calendário e ações sem promessa de envio.
- [x] Implementar barra fora do histórico rolável, retornos ajustáveis, loading/erro/retry e atualização após ação/resposta.
- [x] Rodar testes web/typecheck e verificar desktop/celular em preview isolado sem credenciais ou envio.

### Task 4: Coordenação e entrega

**Files:** apps/worker/src/workers/customer-nudge.ts e teste; packages/database/src/queries/customer-nudge.ts; docs/runbook-carta-atendimento.md.
**Interfaces:** NudgeOpportunity passa operation; worker não cria novo customer_nudge para negócios cobertos pela fila, mantendo tarefas existentes e comportamento anterior com flag desligada.
- [x] Observar teste falhar para carta em piloto versus veículo/flag desligada; implementar guarda.
- [x] Executar pnpm test e pnpm typecheck; registrar falhas preexistentes se houver. Revisão independente do diff final, corrigir achados importantes com teste.
- [x] Documentar ordem migração/deploy/ativação, rollback da flag e limites observados. Deixar trabalho revisável, sem publicar.

## Ledger

- Setup: execução inline autorizada por “Bora seguir”; não solicitar nova aprovação intermediária de plano.
- Ruling: a ferramenta nativa de worktree não retornou; git worktree criado em /private/tmp/carta-atendimento, branch feat/carta-atendimento, base f7c7b55. Nenhum arquivo alheio foi copiado.
- Ruling: usar campos de próxima ação + log de ação para retorno, sem nova tarefa. Evita dupla cobrança e permite transação única; fila cobre data/hora pelo log.
- Pre-flight: Tasks 1/2 compartilham action e retorno ISO; Task 3 usa contratos da API; Task 4 coordena flag. Nenhum conflito identificado.

- Ruling 29/11: usuário esclareceu que as três colunas abrangem TODOS os negócios e a barra varia por funil; removida separação de piloto de cartas, mantendo o mesmo flag rollout desligado.
- Task 1: complete — política, deduplicação, próximo dia útil, aceite curto, histórico truncado e reagendamento com testes.
- Task 2: complete — RPC transacional, acesso por responsável/gestor, paginação e rotas para cinco modalidades; SQL validado em PGlite.
- Task 3: complete — fila comum, ações por funil junto ao compositor; preview desktop/celular sem overflow, botão mantém posição ao rolar histórico, envio de ação validado em backend simulado.
- Task 4: in progress — revisão independente encontrou quatro lacunas, corrigidas; suíte completa anterior passou em 3582 testes; repetindo suíte após ampliação.
- Baseline: execução turbo sem limite teve timeout de request-human.test.ts e saída de workers por concorrência; suite sequencial por pacote com maxWorkers=2 passou integralmente, sem alterar esses testes.

- Task 4: complete — suíte completa em 29/11: 3599 testes passaram (62 shared, 55 banco, 31 web, 17 runtime, 101 API, 32 worker arquivos), exit 0. Regressões posteriores focalizadas: 39 testes da política, 14 SQL e 3 renderizações passaram. Checagem de tipos final em todos os pacotes sem erro.
- Revisão final: seis achados importantes corrigidos e verificados; financiamento usa ramos, agenda respeita hora, pergunta não expira/cai fora por truncamento e data posterior substitui retorno antigo. Lembrete anterior do mesmo acompanhamento não vence antes de reagendamento; documentos permanecem pendentes.
- UI final: fechamento explícito na última etapa; passivo >7 dias separado dentro de cada um dos mesmos três grupos. Sem quarta coluna.
- QA: Playwright em 1365x950 e 390x844 com dados fictícios; sem overflow horizontal, ações não mudaram de posição ao rolar mensagens, POST simulado de ação retornou sucesso. Prévia temporária removida; screenshots em /Users/weslleyvalente/Agente IA/entregas/fila-atendimento.
- Entrega: branch feat/fila-atendimento em /private/tmp/carta-atendimento. Sem push, deploy, migração/ativação em produção ou mensagem a cliente.

- Integração 29/11: origin/main atualizado por fetch, dc2c9bd (#131), incorporado localmente. Preservadas as rotinas de compromissos, encerramento, anulação, rodízio e saúde do provedor. Conflitos de page.tsx e exports resolvidos sem retirar recursos existentes.
- Adaptação de compatibilidade: nova fila respeita commitment_kind de promessa real e due_time; impede somente novo lembrete genérico de proposta para negócio aberto coberto, preservando propostas sem negócio. Inclui encaminhamento sistema_sem_resposta na espera de primeiro atendimento. Novos testes reproduziram falhas antes das correções.
- Verificação após integração: API 1271 testes, web 285, shared 976 e testes focais de banco 43 passaram; worker precisa reinstalar dependência PGlite já declarada no lockfile atual. Instalação sem mudança de versões. Verificação final em andamento.

- Integração validada: API 1271, web 285, shared 976, worker 666 e banco focal 43 testes passaram. Typecheck em todos os pacotes: exit 0. Dependência PGlite do worker atual reinstalada conforme lockfile (falha anterior era somente módulo ausente).
- Revisão de integração: preservado fallback de proposal_followup para proposta sem negócio; só negócios abertos cobertos pela fila suprimem o lembrete duplicado. Regressão reproduzida e corrigida. Nenhum achado importante pendente na revisão.

- Validação real pré-ativação: 804 negócios/799 contatos projetados localmente; 29 lacunas adicionais cobertas (22 sem primeiro atendimento confirmado/handoff, 7 conversa encerrada com negócio aberto). Contexto terminal preservado para não cobrar recusa. 49 negócios sem owner_id apenas sinalizados, sem atribuição automática. Dados de conversa ficaram exclusivamente em temporário local; documento versionado contém agregados.
- Regressões finais: política 45 testes focais/981 compartilhados no total, migração 16 testes SQL, web 285, API focal 6; typecheck global exit0. Nenhuma alteração em produção.
