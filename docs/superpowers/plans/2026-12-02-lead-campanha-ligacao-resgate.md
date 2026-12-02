# Lead de campanha e ligação de resgate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Colocar leads explícitos de campanha no funil e gerar uma ligação urgente para o vendedor após a cadência de IA sem resposta.

**Architecture:** O webhook sincroniza o lead de campanha após persistir a mensagem, sem depender da IA. Antes de enfileirar a despedida final da cadência, o worker cria uma tarefa idempotente `final_call`; a fila de três etapas a mostra em Retomar hoje. O registro da ligação encerra a pendência e aplica o resultado informado pelo vendedor.

**Tech Stack:** TypeScript, Supabase/Postgres, BullMQ, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-02-lead-campanha-ligacao-resgate-design.md`

## Global Constraints
- Só mensagens recebidas com modalidade/produto reconhecível no corpo ou título da campanha entram no funil.
- Criar a tarefa de ligação antes de enfileirar a terceira mensagem da cadência, para não depender do worker de envio concluir depois.
- Atribuir a tarefa ao dono do negócio aberto e vencê-la no mesmo dia em `America/Sao_Paulo`.
- Nunca fechar automaticamente negócio que tenha ligação de resgate pendente.
- Não fazer backfill nem enviar mensagens extras.

## Review Focus
- Campanha com título de produto e mensagem genérica de entrada cria negócio; campanha sem produto reconhecível continua sem modalidade — validar pela política existente.
- Texto de campanha marcado com pergunta pré-preenchida usa modalidade correta — validar estática e via typecheck.
- Envio de despedida sem ID confirmado não cria ligação — inspecionar condição do worker.
- Tarefa existente é deduplicada e não perde responsável — usar `createTaskWithDedup` com owner atual e `assign_on_merge`.
- Negócio não é perdido por `apply_no_reply_closure` com ligação aberta — revisar SQL da migração.

---

### Task 1: Reconhecer intenção no texto de campanha

**Files:**
- Modify: `packages/shared/src/sales-pipeline-policy.ts`
- Inspect: `packages/shared/src/sales-pipeline-policy.test.ts`

- [x] Extrair título/corpo do anúncio e separar do texto real do cliente, inclusive quando o anúncio tiver quebra de linha.
- [x] Sincronizar lead no webhook, antes de takeover/IA desligada; exigir produto/modalidade reconhecível.
- [x] Preservar modalidade/etapa inferidas pelas regras atuais.
- [x] Conferir regra e executar build/typecheck do pacote shared.

### Task 2: Criar e acompanhar tarefa urgente de ligação

**Files:**
- Modify: `packages/shared/src/constants.ts`
- Modify: `packages/shared/src/sales-queue.ts`
- Modify: `apps/worker/src/workers/low-intent-followup.ts`
- Modify: `apps/worker/src/workers/no-reply-closure.ts`
- Create: `apps/worker/src/lib/final-call-task.ts`
- Modify: `packages/shared/src/sales-attendance.ts`
- Modify: `apps/api/src/routes/call-logs/index.ts`
- Inspect: `packages/database/src/queries/tasks.ts`

- [x] Adicionar `final_call` e o rótulo visível “Ligar para o cliente”.
- [x] Criar/deduplicar tarefa urgente antes do envio final; só com negócio aberto e vendedor válido.
- [x] Classificar na fila de três etapas em “Retomar hoje”; resposta posterior sobe para “Preciso responder”.
- [x] Registrar ligação encerra a pendência e encaminha o desfecho sem deixar a conversa desaparecer da fila.
- [x] Repetição do registro usa a mesma chave idempotente e a API mostra quando o histórico foi salvo mas a pendência ainda precisa de atualização.
- [x] Impedir que a IA antecipe a tarefa `final_call`.
- [x] Executar build/typecheck dos pacotes shared, database, worker e web.

### Task 3: Proteger negócio durante ligação pendente

**Files:**
- Create: `supabase/migrations/20261202150000_final_call_before_no_reply_loss.sql`
- Inspect: `supabase/migrations/20261125120000_returning_customer_and_no_reply_closure.sql`

- [x] Substituir `apply_no_reply_closure` preservando comportamento antigo; proteger somente despedidas novas com marcador explícito da tarefa de ligação.
- [x] Registrar razão legível no metadata da mensagem e deixar o negócio aberto.
- [x] Revisar SQL e diff; não aplicar migração diretamente em produção nesta branch.

### Final review

- [x] Revisar diff e referências do novo tipo de tarefa com leitura independente; corrigir retry idempotente do registro de ligação e falha parcial.
- [x] Rodar builds/typechecks dirigidos; não executei testes automatizados.
- [ ] Criar commit e abrir PR contra `main`, sem publicar nem aplicar migração em produção.
