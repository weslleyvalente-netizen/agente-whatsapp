# Tabelas de preço vivas — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A MarIAna passa a cotar consórcio a partir do site de grupos (com regras de modelo editáveis no CRM) e Libera Cred a partir de tabelas publicadas pelo dono via PDF revisado. Tudo atrás de chaves desligadas.

**Architecture:**
- A lógica pura (casar modelo, montar cotação, conferir tabela) fica em `packages/shared/src/price-tables/`.
- O acesso ao site fica num cliente com cache em `packages/agent-runtime/src/price-tables/`.
- O banco ganha 5 tabelas novas (só service role).
- Duas ferramentas novas no registro do agente, rotas Fastify manager-only em `/organizations/:organizationId/price-tables` e uma página Next `/tabelas-de-preco`.
- A troca do texto do prompt é um runbook. Não é código executado.

**Tech Stack:** TypeScript, pnpm/turbo, Fastify, Supabase (Postgres + Storage), AI SDK v7 (`ai`, `@ai-sdk/anthropic`), zod, Next.js, vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-tabelas-de-preco-design.md` (leia antes de cada tarefa; ele manda sobre este plano).

## Global Constraints

- Nada de merge, deploy, aplicar migração, mudar chave, reiniciar serviço ou editar prompt de produção. O trabalho termina em commits no ramo. A migração é **só o arquivo**, e o dono aplica manualmente; nunca `supabase db push`.
- Chaves novas `consult_consorcio` e `consult_liberacred` têm padrão `false`. Com as duas desligadas, `buildToolsForAgent` devolve exatamente o mesmo conjunto de hoje.
- Fonte do consórcio: `CONSORCIO_COLETA_BASE_URL`, padrão `https://ferramentas.motoetrilha.com.br`; endpoints `/ferramentas/coleta.json` e `/status`. Sem credencial.
- Limite de idade da coleta padrão: 36 h. Tolerância de prazo-alvo: 3 meses (empate fica com o menor prazo). Prazos-alvo padrão de motos: `[36,48,60,72,80]`. Alerta de variação do Libera Cred: 15%. Tolerância da conferência do valor de entrada: R$ 0,05.
- Texto padrão de `reduced_quota_notice`, exato: `Atenção: esta é uma cota com parcela reduzida até a contemplação. Até ser contemplado, o crédito considerado é de {credito_ate_contemplacao} (o crédito cheio do plano é {credito_cheio}). As condições depois da contemplação o consultor explica em detalhe.`
- As ferramentas nunca devolvem `historico_lance_livre` nem lance sugerido.
- `consorcio_unmatched_queries` guarda só o texto normalizado do modelo. Nada de telefone, nome, conversa ou contato.
- Todas as rotas novas: auth + membro da organização + `isManager`, senão 403.
- Novas tabelas: RLS ligada e nenhuma policy (só service role), como `lead_ad_touches`.
- Custo da leitura do PDF registrado com `source: "liberacred_import"`.
- Textos de interface em português.
- Valores em reais formatados `R$ 1.234,56` em tudo que a MarIAna recebe.

## Review Focus

1. **Site fora do ar, lento ou respondendo HTML/erro**: a ferramenta devolve `indisponivel` em até ~8 s e nunca lança exceção para o agente. Teste na Tarefa 4.
2. **Cliente escreve o modelo cheio de ruído** ("quero a titan 160 2025 vermelha", "AÉROX"): casa pela regra cujas palavras estão todas no texto, preferindo a regra com mais palavras. Teste na Tarefa 1.
3. **Bem da regra sumiu do site** (grupo encheu ou o nome mudou): a ferramenta devolve `bem_sem_vagas` e não inventa outro bem. A tela marca a regra com aviso. Testes nas Tarefas 1 e 8.
4. **Leitura do PDF com números em formato brasileiro ou percentuais como "30%"**: os valores são normalizados para número antes das conferências. Teste na Tarefa 2.
5. **Publicar com alerta não confirmado, ou duas tabelas publicadas no mesmo programa**: a API recusa (409), e o índice único parcial garante no banco. Testes nas Tarefas 3 e 6.

---

### Task 1: Lógica pura da cotação de consórcio (shared)

**Files:**
- Create: `packages/shared/src/price-tables/consorcio.ts`
- Create: `packages/shared/src/price-tables/__fixtures__/coleta-2026-12-02.json` (copiar de `docs/superpowers/plans/fixtures/coleta-2026-12-02.json`)
- Test: `packages/shared/src/price-tables/consorcio.test.ts`
- Modify: `packages/shared/src/index.ts` (exportar `./price-tables/consorcio.js`)

**Interfaces:**
- Produces:
  - `interface ColetaCredito { produto: string; grupo: string; bem: string; valor_credito: number; valor_credito_efetivo: number | null; taxa_adm_pct: number; tipo_venda: string; prazo_contratado: number; vagas: number; parcela: number }`
  - `interface ConsorcioRule { id: string; label: string; aliases: string[]; site_bem: string; produto: string; observacao: string | null; ativo: boolean }`
  - `interface ConsorcioQuoteItem { prazo: number; parcela: number; valor_credito: number; taxa_adm_pct: number; tipo_venda: string; grupo: string; vagas: number; reajuste: "IPCA" | null }`
  - `interface ReducedQuoteItem extends ConsorcioQuoteItem { credito_ate_contemplacao: number; credito_cheio: number }`
  - `type ConsorcioQuote = { status: "ok"; bem: string; produto: string; coleta: string; itens: ConsorcioQuoteItem[]; menor_parcela: ConsorcioQuoteItem; parcela_reduzida_ate_contemplacao: null | { aviso: string; itens: ReducedQuoteItem[] }; observacao: string | null } | { status: "sem_regra" | "bem_sem_vagas" | "indisponivel"; coleta?: string }`
  - `normalizeModelText(s: string): string`: minúsculas, sem acento, travessões e pontuação viram espaço, espaços colapsados.
  - `matchConsorcioRule(rules: ConsorcioRule[], text: string): ConsorcioRule | null`: só regras ativas. Uma regra casa se todas as palavras de `label` ou de algum alias estão nas palavras do texto. Vence a que casou com mais palavras; empate fica com a primeira.
  - `buildConsorcioQuote(rows: ColetaCredito[], bem: string, opts: { targets: number[]; toleranceMonths: number; reducedNotice: string; coletaLabel: string; observacao?: string | null }): ConsorcioQuote`
  - `selectBensByCredit(rows: ColetaCredito[], produto: string, credito: number, limit: number): string[]`: bens distintos do produto ordenados por `|valor_credito - credito|`; empate fica com o menor `valor_credito`.
  - `isColetaStale(lastSuccessAtISO: string | null, nowISO: string, maxAgeHours: number): boolean`: `null` conta como velho.
  - `formatColetaLabel(coletadoEmISO: string): string`: `"coleta de dd/mm às hh:mm"` em America/Sao_Paulo.
  - `formatBRL(n: number): string`: `"R$ 1.234,56"`.
  - `renderReducedNotice(template: string, v: { credito_ate_contemplacao: number; credito_cheio: number }): string`
  - `DEFAULT_REDUCED_QUOTA_NOTICE: string` (o texto exato das Global Constraints)

- [ ] **Step 1: Write the failing tests**, carregando a fixture com `JSON.parse(readFileSync(...))`.

```ts
const rows = fixture.creditos as ColetaCredito[];
const opts = { targets: [36,48,60,72,80], toleranceMonths: 3, reducedNotice: DEFAULT_REDUCED_QUOTA_NOTICE, coletaLabel: "coleta de 02/12 às 08:13" };

it("prazos-alvo usam o prazo mais próximo e a menor parcela (Factor ED TOP)", () => {
  const q = buildConsorcioQuote(rows, "FACTOR 150 ED - 110% TOP", opts);
  expect(q.status).toBe("ok");
  expect(q.itens.map(i => [i.prazo, i.parcela])).toEqual([[35,823.6],[48,620.03],[60,511.28],[75,427.92],[80,403.43]]);
  expect(q.menor_parcela).toMatchObject({ prazo: 80, parcela: 403.43, valor_credito: 23428 });
  expect(q.parcela_reduzida_ate_contemplacao).toBeNull();
});
it("FZ15 sem TOP (equivalente da CG 160 Titan)", () => {
  const q = buildConsorcioQuote(rows, "FZ15 FAZER ABS", opts);
  expect(q.itens.find(i => i.prazo === 60)!.parcela).toBe(530.73);
  expect(q.menor_parcela.valor_credito).toBe(24319);
});
it("MT-03 tem 36/47/60/72 e não 80", () => {
  expect(buildConsorcioQuote(rows, "MT 03 ABS CONNECTED - TOP 110%", opts).itens.map(i => i.prazo)).toEqual([36,47,60,72]);
});
it("cota reduzida vai para bloco separado com aviso preenchido", () => {
  const q = buildConsorcioQuote(rows, "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)", { ...opts, targets: [] });
  expect(q.status).toBe("ok");
  expect(q.itens).toEqual([]);
  expect(q.parcela_reduzida_ate_contemplacao!.itens[0]).toMatchObject({ prazo: 60, parcela: 555.62, credito_ate_contemplacao: 26600, credito_cheio: 38000, reajuste: "IPCA" });
  expect(q.parcela_reduzida_ate_contemplacao!.aviso).toContain("R$ 26.600,00");
  expect(q.parcela_reduzida_ate_contemplacao!.aviso).toContain("R$ 38.000,00");
});
it("'FLUO - 70%' não é cota reduzida", () => {
  expect(buildConsorcioQuote(rows, "FLUO ABS HYBRID CONNECTED - 70%", opts).parcela_reduzida_ate_contemplacao).toBeNull();
});
it("bem inexistente devolve bem_sem_vagas", () => {
  expect(buildConsorcioQuote(rows, "BROS 160", opts)).toEqual({ status: "bem_sem_vagas", coleta: "coleta de 02/12 às 08:13" });
});
it("casa modelo com ruído e prefere a regra mais específica", () => {
  const rules = [
    { id: "1", label: "FZ15", aliases: ["fazer 150"], site_bem: "FZ15 FAZER ABS - 110% TOP", produto: "Motocicletas", observacao: null, ativo: true },
    { id: "2", label: "CG 160 Titan", aliases: ["titan 160", "cg titan"], site_bem: "FZ15 FAZER ABS", produto: "Motocicletas", observacao: null, ativo: true },
    { id: "3", label: "Aerox", aliases: [], site_bem: "AEROX ABS CONNECTED – 110% TOP", produto: "Motocicletas", observacao: null, ativo: false },
  ];
  expect(matchConsorcioRule(rules, "quero a TITAN 160 2025 vermelha")!.id).toBe("2");
  expect(matchConsorcioRule(rules, "Fazer 150 ABS")!.id).toBe("1");
  expect(matchConsorcioRule(rules, "ÁEROX")).toBeNull(); // regra inativa
});
it("normaliza travessão e acento", () => {
  expect(normalizeModelText("AEROX ABS CONNECTED – 110% TOP")).toBe("aerox abs connected 110 top");
});
it("selectBensByCredit escolhe os mais próximos do produto", () => {
  expect(selectBensByCredit(rows, "Automóveis", 38000, 3)).toEqual(["AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)", "AUTOMÓVEL R$ 37.000,00", "AUTOMÓVEL R$ 39.000,00"]);
});
it("isColetaStale", () => {
  expect(isColetaStale("2026-12-02T08:14:05-03:00", "2026-12-03T20:13:00-03:00", 36)).toBe(false);
  expect(isColetaStale("2026-12-02T08:14:05-03:00", "2026-12-03T21:15:00-03:00", 36)).toBe(true);
  expect(isColetaStale(null, "2026-12-03T10:00:00-03:00", 36)).toBe(true);
});
it("formatColetaLabel em horário de Brasília", () => {
  expect(formatColetaLabel("2026-12-02T11:13:56.073624+00:00")).toBe("coleta de 02/12 às 08:13");
});
```

- [ ] **Step 2: Run** `pnpm --filter @aula-agente/shared test -- price-tables/consorcio`. Expected: FAIL (módulo inexistente).
- [ ] **Step 3: Implement** `consorcio.ts` com as assinaturas acima.
  - Linhas com `valor_credito_efetivo != null` só entram no bloco reduzido. O bloco reduzido usa os mesmos alvos; com `targets` vazio, usa todas as linhas reduzidas, uma por prazo, com a menor parcela.
  - `menor_parcela` considera só as linhas normais. Se só há linhas reduzidas, `menor_parcela` é a menor reduzida sem os campos extras, e `itens` fica vazio.
  - Produto sem alvos (`targets: []`) e com linhas normais: `itens` = [menor prazo disponível, menor parcela], sem repetir.
  - `reajuste: "IPCA"` quando `tipo_venda` contém "IPCA".
- [ ] **Step 4: Run** o mesmo comando. Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): cotação de consórcio a partir da coleta do site`.

### Task 2: Conferências do Libera Cred, schemas e tipos compartilhados

**Files:**
- Create: `packages/shared/src/price-tables/liberacred.ts`
- Test: `packages/shared/src/price-tables/liberacred.test.ts`
- Modify: `packages/shared/src/types/agent.ts` (`ToolsConfig`: `consult_consorcio?: boolean; consult_liberacred?: boolean`)
- Modify: `packages/shared/src/schemas/agent.ts` (`toolsConfigSchema`: as duas chaves `z.boolean().default(false)`)
- Modify: `packages/shared/src/schemas/agent.test.ts` (padrão false)
- Modify: `packages/shared/src/types/ai-usage-event.ts` (`| "liberacred_import"`)
- Modify: `packages/shared/src/index.ts`

**Interfaces:**
- Produces:
  - `liberaCredRowSchema = z.object({ modelo: z.string().min(1), valor_base: z.number().positive().nullable(), entrada_pct: z.number().min(0).max(100).nullable(), valor_entrada: z.number().nonnegative().nullable(), parcelas: z.record(z.string().regex(/^\d+$/), z.number().positive()) })`; `type LiberaCredRow = z.infer<...>`
  - `liberaCredExtractionSchema = z.object({ programa: z.string(), vigente_em: z.string().nullable() /* YYYY-MM-DD */, conditions_text: z.string(), rows: z.array(liberaCredRowSchema) })`
  - `liberaCredDraftUpdateSchema = z.object({ programa: z.string().min(1), vigente_em: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), conditions_text: z.string(), rows: z.array(liberaCredRowSchema).min(1), acknowledged_flags: z.array(z.string()) })`
  - `consorcioRuleInputSchema = z.object({ label: z.string().min(1), aliases: z.array(z.string()), site_bem: z.string().min(1), produto: z.string().min(1), observacao: z.string().nullable(), ativo: z.boolean() })`
  - `priceTableSettingsSchema = z.object({ consorcio_prazos: z.record(z.string(), z.array(z.number().int().positive())), consorcio_max_age_hours: z.number().int().min(1).max(168), reduced_quota_notice: z.string().min(10), liberacred_change_alert_pct: z.number().positive() })`
  - `DEFAULT_PRICE_TABLE_SETTINGS`: os valores das Global Constraints.
  - Tipos `PriceTableSettings`, `LiberaCredExtraction`, `LiberaCredDraftUpdate` e `ConsorcioRuleInput`, como `z.infer` dos schemas acima.
  - `parseBrNumber(s: string | number): number | null`: `"R$ 1.234,56"` → 1234.56, `"30%"` → 30, `"8.952,66"` → 8952.66, `12` → 12, `""` → null.
  - `interface LiberaCredFlag { id: string; level: "erro" | "alerta"; modelo: string | null; message: string }`. O `id` é estável, por exemplo `entrada:FZ25:30`, para o reconhecimento pelo dono.
  - `checkLiberaCredDraft(draft: { vigente_em: string | null; rows: LiberaCredRow[] }, previous: { vigente_em: string; rows: LiberaCredRow[] } | null, alertPct: number): LiberaCredFlag[]`

- [ ] **Step 1: Write the failing tests:**

```ts
const fz25 = (o = {}) => ({ modelo: "FZ25 FAZER ABS", valor_base: 29842.2, entrada_pct: 30, valor_entrada: 8952.66, parcelas: { "12": 946.64, "18": 637.23 }, ...o });
it("tabela correta não gera alertas", () => {
  expect(checkLiberaCredDraft({ vigente_em: "2026-01-08", rows: [fz25()] }, null, 15)).toEqual([]);
});
it("entrada que não bate com base × % é erro", () => {
  const f = checkLiberaCredDraft({ vigente_em: "2026-01-08", rows: [fz25({ valor_entrada: 8925.66 })] }, null, 15);
  expect(f).toEqual([expect.objectContaining({ id: "entrada:FZ25 FAZER ABS:30", level: "erro" })]);
});
it("parcela que não diminui com o prazo é erro", () => {
  expect(checkLiberaCredDraft({ vigente_em: "2026-01-08", rows: [fz25({ parcelas: { "12": 600, "18": 637.23 } })] }, null, 15)[0].level).toBe("erro");
});
it("variação acima do limite, modelo sumido e vigência mais antiga são alertas", () => {
  const prev = { vigente_em: "2026-09-23", rows: [fz25(), fz25({ modelo: "TTR 230" })] };
  const ids = checkLiberaCredDraft({ vigente_em: "2026-01-08", rows: [fz25({ parcelas: { "12": 1100, "18": 637.23 } })] }, prev, 15).map(f => f.id);
  expect(ids).toEqual(expect.arrayContaining(["variacao:FZ25 FAZER ABS:30:12", "sumiu:TTR 230", "vigencia-antiga"]));
});
it("sem vigência é erro", () => {
  expect(checkLiberaCredDraft({ vigente_em: null, rows: [fz25()] }, null, 15).map(f => f.id)).toContain("sem-vigencia");
});
it("parseBrNumber", () => {
  expect(parseBrNumber("R$ 1.234,56")).toBe(1234.56);
  expect(parseBrNumber("30%")).toBe(30);
  expect(parseBrNumber("8.952,66")).toBe(8952.66);
  expect(parseBrNumber("")).toBeNull();
});
it("toolsConfigSchema liga as consultas desligadas por padrão", () => {
  const t = toolsConfigSchema.parse({});
  expect(t.consult_consorcio).toBe(false);
  expect(t.consult_liberacred).toBe(false);
});
```

- [ ] **Step 2: Run** `pnpm --filter @aula-agente/shared test -- price-tables/liberacred schemas/agent`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Linhas e modelos são casados pela chave `modelo` + `entrada_pct`.
  - A variação compara cada prazo presente nas duas versões.
  - O erro de conferência de entrada só ocorre quando os três campos (base, %, entrada) existem.
- [ ] **Step 4: Run** de novo, e também `pnpm --filter @aula-agente/shared typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): conferências e schemas das tabelas Libera Cred`.

### Task 3: Migração e consultas no banco

**Files:**
- Create: `supabase/migrations/20261203120000_price_tables.sql`
- Create: `packages/database/src/queries/price-tables.ts`
- Test: `packages/database/src/queries/price-tables.test.ts` (cliente Supabase simulado, no mesmo estilo dos testes de queries existentes)
- Modify: `packages/database/src/index.ts`

**Interfaces:**
- Consumes: tipos da Tarefa 1 (`ConsorcioRule`) e da Tarefa 2 (`LiberaCredRow`, `DEFAULT_PRICE_TABLE_SETTINGS`).
- Produces:
  - `listConsorcioRules(db, orgId: string, opts?: { activeOnly?: boolean }): Promise<ConsorcioRule[]>`
  - `insertConsorcioRule(db, orgId, input, userId): Promise<ConsorcioRule>`
  - `updateConsorcioRule(db, orgId, id, input, userId): Promise<ConsorcioRule>`
  - `deleteConsorcioRule(db, orgId, id): Promise<void>`
  - `getPriceTableSettings(db, orgId): Promise<PriceTableSettings>`: sem linha, devolve `DEFAULT_PRICE_TABLE_SETTINGS`.
  - `upsertPriceTableSettings(db, orgId, s, userId): Promise<PriceTableSettings>`
  - `recordUnmatchedConsorcioQuery(db, orgId, normalizedText: string): Promise<void>`: RPC `record_consorcio_unmatched`.
  - `listUnmatchedConsorcioQueries(db, orgId, limit: number): Promise<{ text: string; count: number; last_seen_at: string }[]>`
  - `interface LiberaCredTable { id: string; programa: string; status: "draft"|"published"|"archived"; vigente_em: string | null; conditions_text: string; source_pdf_path: string | null; extraction_flags: LiberaCredFlag[]; acknowledged_flags: string[]; published_at: string | null; created_at: string; rows: LiberaCredRow[] }`
  - `listLiberaCredTables(db, orgId): Promise<LiberaCredTable[]>`, com as linhas e em ordem de `created_at` decrescente.
  - `getPublishedLiberaCredTables(db, orgId): Promise<LiberaCredTable[]>`
  - `getLiberaCredTable(db, orgId, id): Promise<LiberaCredTable | null>`
  - `createLiberaCredDraft(db, orgId, d: { programa; vigente_em; conditions_text; rows; source_pdf_path; extraction_flags }, userId): Promise<LiberaCredTable>`
  - `replaceLiberaCredDraft(db, orgId, id, d: LiberaCredDraftUpdate & { extraction_flags }): Promise<LiberaCredTable>`: recusa se `status != 'draft'`.
  - `publishLiberaCredTable(db, orgId, id, userId): Promise<LiberaCredTable>`: RPC `publish_liberacred_table`.

- [ ] **Step 1: Write the migration.** Idempotente, no estilo de `20261113120000_lead_ad_touches.sql`, com comentários em português:
  - `consorcio_model_rules`: colunas da spec 8.1 e `UNIQUE (organization_id, label)`.
  - `price_table_settings`: `organization_id` PK e as 4 colunas, com os padrões das Global Constraints.
  - `consorcio_unmatched_queries`: `(organization_id, text)` PK, `count int`, `first_seen_at`, `last_seen_at`.
  - `liberacred_tables`: inclui `acknowledged_flags text[] default '{}'` e o índice único parcial `ON (organization_id, programa) WHERE status = 'published'`.
  - `liberacred_rows`: `table_id` FK com ON DELETE CASCADE e `ordem int`.
  - RLS ligada em todas as tabelas, sem policies.
  - Função `record_consorcio_unmatched(p_org uuid, p_text text)` com upsert que incrementa.
  - Função `publish_liberacred_table(p_org uuid, p_table uuid, p_user uuid)`, numa única transação: arquiva a `published` do mesmo programa; publica a tabela, que precisa estar em `draft`; preenche `published_at`/`published_by`; devolve o id.
  - Bucket privado `price-table-pdfs`, PDF, 20 MB, no padrão de `00026_agent_media_bucket.sql`.
  - `ai_usage_events_source_check` recriado com `'liberacred_import'` somado à lista atual (ver `20261105120000_seller_message_suggestion_usage_source.sql`).
  - Semente das regras da spec 8.1 para a org `cf01d00d-77f9-42bf-afd7-f22819f201c8`, com `ON CONFLICT DO NOTHING`. Os `site_bem` são os nomes exatos da fixture e da lista do site de 02/12/2026. Se um nome não estiver na fixture, conferir em `https://ferramentas.motoetrilha.com.br/ferramentas/coleta.json`, campo `bem`.
- [ ] **Step 2: Write the failing query tests.**
  - `getPriceTableSettings` sem linha devolve `DEFAULT_PRICE_TABLE_SETTINGS`.
  - `replaceLiberaCredDraft` em tabela `published` lança `"Tabela já publicada não pode ser editada"`.
  - `publishLiberaCredTable` chama a RPC `publish_liberacred_table` com `{ p_org, p_table, p_user }`.
  - `recordUnmatchedConsorcioQuery` chama a RPC com o texto recebido.
- [ ] **Step 3: Run** `pnpm --filter @aula-agente/database test -- price-tables`. Expected: FAIL.
- [ ] **Step 4: Implement** `price-tables.ts`.
- [ ] **Step 5: Run** o mesmo comando e também `pnpm --filter @aula-agente/database typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(database): tabelas de preço (migração não aplicada) e consultas`.

### Task 4: Cliente do site e ferramentas da MarIAna

**Files:**
- Create: `packages/agent-runtime/src/price-tables/coleta-client.ts`
- Create: `packages/agent-runtime/src/tools/consult-consorcio.ts`
- Create: `packages/agent-runtime/src/tools/consult-liberacred.ts`
- Modify: `packages/agent-runtime/src/tools/registry.ts`
- Modify: `packages/agent-runtime/src/index.ts` (exportar `getColetaSnapshot`, `resolveConsorcioQuote`)
- Test: `packages/agent-runtime/src/price-tables/coleta-client.test.ts`, `packages/agent-runtime/src/tools/consult-consorcio.test.ts`, `packages/agent-runtime/src/tools/consult-liberacred.test.ts`, `packages/agent-runtime/src/tools/registry.test.ts`

**Interfaces:**
- Consumes: Tarefas 1, 2 e 3.
- Produces:
  - `getColetaSnapshot(opts?: { fetchImpl?: typeof fetch; now?: () => number }): Promise<{ coletadoEm: string; lastSuccessAt: string | null; rows: ColetaCredito[] } | null>`.
    - Busca `/status` com timeout de 4 s. Se o `coletado_em` mudou ou o cache tem mais de 15 min, busca `coleta.json` com timeout de 8 s e descarta `historico_lance_livre`.
    - Com erro, devolve o último cache válido, ou `null` se não houver.
    - Nunca lança exceção.
    - `lastSuccessAt` vem de `status.last_success_at`, senão de `coletado_em`.
  - `resolveConsorcioQuote(db, orgId: string, input: { modelo?: string; produto?: string; credito_desejado?: number }, opts: { recordUnmatched: boolean; snapshot?: Awaited<ReturnType<typeof getColetaSnapshot>> }): Promise<ConsorcioQuote | { status: "ok_multi"; coleta: string; opcoes: ConsorcioQuote[] }>`
    - Com `modelo`, segue o caminho por regra.
    - Sem `modelo` e com `credito_desejado`, usa até 3 bens de `selectBensByCredit`, com `produto` padrão `"Automóveis"`.
    - Snapshot nulo ou velho (`isColetaStale` com `consorcio_max_age_hours`) devolve `indisponivel`.
    - Sem regra: grava o texto em `consorcio_unmatched_queries` se `recordUnmatched` e devolve `sem_regra`.
    - Os alvos vêm de `settings.consorcio_prazos[produto] ?? []`.
  - `createConsultConsorcioTool({ organizationId, sandbox }): Tool`, de nome `consultarConsorcio`.
    - Descrição em português: usar sempre que o cliente pedir valor, parcela ou crédito de consórcio; nunca informar valor fora do retorno; citar a `coleta`; repassar o `aviso` da cota reduzida; em `sem_regra`, `bem_sem_vagas` ou `indisponivel`, não cotar e oferecer o consultor.
    - `inputSchema`: `{ modelo?: string, produto?: "Motocicletas"|"Automóveis"|"Imóveis"|"Motor de popa"|"Caminhões", credito_desejado?: number }`.
    - Usa `recordUnmatched: !sandbox`.
  - `createConsultLiberaCredTool({ organizationId }): Tool`, de nome `consultarLiberaCred`.
    - Devolve `{ status: "ok", programas: [{ programa, tabela: "tabela de dd/mm/aaaa", condicoes, linhas }] }`.
    - Com `modelo`, filtra as linhas pelo casamento de palavras `normalizeModelText`, nos dois sentidos.
    - Modelo sem linha em nenhum programa: `{ status: "modelo_fora_do_programa" }`. Sem tabela publicada: `{ status: "indisponivel" }`.
  - Registro: `if (toolsConfig.consult_consorcio) tools.consultarConsorcio = ...`; `if (toolsConfig.consult_liberacred) tools.consultarLiberaCred = ...`. Funciona igual no sandbox, porque é só leitura.

- [ ] **Step 1: Write the failing tests.**
  - `coleta-client`:
    - (a) caminho feliz com `fetchImpl` simulado devolvendo a fixture e o status; tira o histórico;
    - (b) `/status` devolvendo 500 depois de um sucesso devolve o cache;
    - (c) primeira chamada com `fetch` que rejeita (timeout simulado) devolve `null`;
    - (d) `coleta.json` devolvendo HTML (`text/html`, corpo `<html>`) devolve `null` sem lançar.
  - `consult-consorcio`:
    - regra "CG 160 Titan" → `FZ15 FAZER ABS` com 60x 530.73;
    - modelo desconhecido → `sem_regra` e `recordUnmatchedConsorcioQuery` chamado com `"bros 160"`;
    - o mesmo no sandbox → não chama;
    - `lastSuccessAt` de 40 h atrás → `indisponivel`;
    - `credito_desejado: 38000` sem modelo → `ok_multi` com 3 opções, sendo a primeira a reduzida (só bloco reduzido).
  - `registry`:
    - com `consult_consorcio`/`consult_liberacred` ausentes, as chaves de `buildToolsForAgent` são idênticas às de hoje (fixar a lista atual no teste);
    - com as duas `true`, aparecem `consultarConsorcio` e `consultarLiberaCred`.
  - `consult-liberacred`:
    - "fz25" acha "FZ25 FAZER ABS";
    - "NMAX" com tabela sem NMAX → `modelo_fora_do_programa`;
    - sem publicadas → `indisponivel`.
- [ ] **Step 2: Run** `pnpm --filter @aula-agente/agent-runtime test -- price-tables consult registry`. Expected: FAIL.
- [ ] **Step 3: Implement.** Cache em variável de módulo, com `__resetColetaCacheForTests()` exportado só para testes. `CONSORCIO_COLETA_BASE_URL` lida a cada chamada.
- [ ] **Step 4: Run** de novo e também `pnpm --filter @aula-agente/agent-runtime typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(agent-runtime): ferramentas consultarConsorcio e consultarLiberaCred (desligadas)`.

### Task 5: API do consórcio

**Files:**
- Create: `apps/api/src/routes/price-tables/index.ts`
- Test: `apps/api/src/routes/price-tables/index.test.ts`
- Modify: `apps/api/src/server.ts` (registrar)

**Interfaces:**
- Consumes: Tarefas 1 a 4.
- Produces. Rotas sob `/organizations/:organizationId/price-tables`; todas manager-only (403 `{ error: "Acesso restrito." }`), seguindo o hook de `routes/manual-financing/index.ts`:
  - `GET /consorcio` → `{ coleta: { coletado_em, last_success_at, stale: boolean } | null, settings, rules: (ConsorcioRule & { bem_no_site: boolean })[], unmatched, bens: { produto, bem, valor_credito, top: boolean }[] }`. `bens` são os distintos do snapshot, com `top = /TOP/.test(bem)`.
  - `POST /consorcio/rules` (body `consorcioRuleInputSchema`) → 201 com a regra. O `site_bem` precisa existir no snapshot atual, senão 400 `"Bem não encontrado no site de grupos"`.
  - `PATCH /consorcio/rules/:ruleId`, com a mesma validação.
  - `DELETE /consorcio/rules/:ruleId` → 204.
  - `PUT /settings` (body `priceTableSettingsSchema`) → as configurações salvas.
  - `POST /consorcio/preview` (body `{ modelo?, produto?, credito_desejado? }`) → o mesmo retorno de `resolveConsorcioQuote` com `recordUnmatched: false`.

- [ ] **Step 1: Write the failing tests** (Fastify `inject`, com auth e banco simulados como em `routes/manual-financing/index.test.ts`):
  - vendedor não-gestor → 403 em `GET /consorcio`;
  - gestor → 200 com `rules[0].bem_no_site === false` quando o `site_bem` não está no snapshot;
  - `POST /rules` com bem fora do site → 400;
  - `PUT /settings` com `consorcio_max_age_hours: 0` → 400;
  - `POST /consorcio/preview {modelo:"titan 160"}` → 200 com `status: "ok"`.
- [ ] **Step 2: Run** `pnpm --filter @aula-agente/api test -- price-tables`. Expected: FAIL.
- [ ] **Step 3: Implement** e registrar em `server.ts`, ao lado de `manualFinancingRoutes`.
- [ ] **Step 4: Run** de novo e também `pnpm --filter @aula-agente/api typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): rotas de regras e configuração do consórcio`.

### Task 6: API do Libera Cred (leitura do PDF, rascunho, publicação)

**Files:**
- Create: `apps/api/src/services/liberacred-import.service.ts`
- Modify: `apps/api/src/routes/price-tables/index.ts`
- Test: `apps/api/src/services/liberacred-import.service.test.ts`, `apps/api/src/routes/price-tables/liberacred.test.ts`

**Interfaces:**
- Consumes: Tarefas 2 e 3; `createModel`, `resolveApiKey`, `extractTokenUsage` (agent-runtime); `recordAiUsageEvent` (database).
- Produces:
  - `extractLiberaCredFromPdf(params: { pdf: Buffer; organizationId: string; generate?: typeof generateObject }): Promise<{ extraction: LiberaCredExtraction; flags: LiberaCredFlag[] }>`.
    - Escolhe o agente ativo mais antigo da organização com provedor `anthropic`. Se não houver, lança `"Nenhum agente Anthropic ativo para ler o PDF"`, que vira 409.
    - Usa `generateObject` com `liberaCredExtractionSchema` e mensagem de usuário `[{ type: "text", text: instruções }, { type: "file", data: pdf, mediaType: "application/pdf" }]`. Conferir o nome exato do campo da parte de arquivo na versão do `ai` instalada.
    - Instruções em português:
      - extrair todos os modelos e todas as linhas de entrada;
      - números como número;
      - `vigente_em` da frase "Valores vigentes em";
      - `conditions_text` com as regras de concessão do rodapé, sem SAC/ouvidoria;
      - `programa` como "Libera Cred" + prazos encontrados (ex.: "Libera Cred 12x/18x").
    - Registra o custo com `source: "liberacred_import"`.
    - Compara com a publicada do mesmo `programa` via `checkLiberaCredDraft`.
  - Rotas:
    - `GET /liberacred` → `{ tables: LiberaCredTable[] }`.
    - `POST /liberacred/import` (multipart; campo `file`; só `application/pdf`; até 20 MB). Sobe para `price-table-pdfs/{orgId}/{uuid}.pdf`, extrai e cria o rascunho → 201 `LiberaCredTable`.
    - `POST /liberacred/drafts` (`{ programa }`) → rascunho vazio para digitação manual.
    - `PUT /liberacred/drafts/:tableId` (`liberaCredDraftUpdateSchema`) → recalcula `extraction_flags` com `checkLiberaCredDraft` e salva.
    - `POST /liberacred/drafts/:tableId/publish` → recalcula as flags. Se existir flag `erro`, ou flag `alerta` fora de `acknowledged_flags`, devolve 409 `{ error: "Há alertas sem confirmação", flags }`. Senão publica.
    - `GET /liberacred/:tableId/pdf` → `{ url }` assinada por 10 min.

- [ ] **Step 1: Write the failing tests.**
  - Serviço:
    - com `generate` simulado devolvendo duas linhas do PDF real (FZ25 30% e FZ15 30%), devolve a extração e `flags: []`;
    - com o valor de entrada da FZ25 errado, devolve a flag `entrada:FZ25 FAZER ABS:30`;
    - registra o custo com `liberacred_import`.
  - Rotas:
    - upload de `text/plain` → 400;
    - publicar com alerta não reconhecido → 409; reconhecido → 200;
    - publicar com flag `erro`, mesmo reconhecida → 409;
    - não-gestor → 403.
- [ ] **Step 2: Run** `pnpm --filter @aula-agente/api test -- liberacred`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** de novo e também typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): importação de PDF e publicação das tabelas Libera Cred`.

### Task 7: Retomada de Libera Cred no worker usa a tabela publicada

**Files:**
- Modify: `apps/worker/src/lib/libera-cred-resumption-message.ts`
- Test: `apps/worker/src/lib/libera-cred-resumption-message.test.ts` (ajustar ou criar)

**Interfaces:**
- Consumes: `getPublishedLiberaCredTables` (Tarefa 3) e `isLiberaCredTableOutdated` (já existe).

- [ ] **Step 1: Write the failing tests.**
  - Sem tabela publicada → `{ outdated: true }` com o aviso atual, e o embedding/`searchKnowledgeChunks` não é chamado.
  - Com uma tabela publicada (`vigente_em` 2026-11-20, hoje 2026-12-03, `tableMaxAgeDays` 60) → o `prompt` passado a `generateObject` contém `"FZ25 FAZER ABS"` e `"tabela de 20/11/2026"`, e o resultado termina com `" (tabela vigente em 20/11/2026)"`.
  - Com `vigente_em` mais antiga que `tableMaxAgeDays` → `outdated: true`.
- [ ] **Step 2: Run** `pnpm --filter @aula-agente/worker test -- libera-cred-resumption`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Trocar a busca vetorial pela leitura das tabelas publicadas.
  - Montar o texto: por programa, linhas `modelo | entrada % | valor entrada | prazo: parcela…` e condições.
  - Chamar `isLiberaCredTableOutdated(vigente_em, published_at, today, max)`.
  - Manter `suggestionSchema` e o restante do fluxo.
- [ ] **Step 4: Run** de novo e typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(worker): retomada de Libera Cred lê a tabela publicada`.

### Task 8: Telas do CRM

**Files:**
- Create: `apps/web/src/app/(dashboard)/tabelas-de-preco/page.tsx`
- Create: `apps/web/src/components/price-tables/consorcio-tab.tsx`
- Create: `apps/web/src/components/price-tables/liberacred-tab.tsx`
- Create: `apps/web/src/components/price-tables/liberacred-review.tsx`
- Create: `apps/web/src/lib/price-tables.ts` (chamadas `apiFetch` e helpers puros)
- Test: `apps/web/src/lib/price-tables.test.ts`
- Modify: `apps/web/src/components/layout/nav-items.ts` (`{ name: "Tabelas de preço", href: "/tabelas-de-preco", icon: Table2, managerOnly: true }`, depois de "Financiamento")
- Modify: `apps/web/src/components/agents/config/ferramentas-section.tsx` (duas chaves: "Consultar consórcio (site de grupos)" e "Consultar Libera Cred (tabela publicada)")

**Interfaces:**
- Consumes: as rotas das Tarefas 5 e 6.
- Produces, em `lib/price-tables.ts` e puros:
  - `pendingFlags(table: LiberaCredTable): LiberaCredFlag[]`: erros mais alertas não reconhecidos.
  - `canPublish(table): boolean`
  - `formatPrazos(p: number[]): string` → `"36 48 60 72 80"`
  - `parsePrazos(s: string): number[] | null`: inteiros positivos, sem repetir, em ordem crescente; texto inválido → `null`.
  - `ruleWarning(rule): string | null` → `"Bem não está mais no site"` quando `!bem_no_site`.

- [ ] **Step 1: Write the failing tests** dos helpers:
  - `parsePrazos("80, 36 48 48")` → `[36,48,80]`;
  - `parsePrazos("abc")` → `null`;
  - `canPublish` falso com 1 alerta não reconhecido e verdadeiro depois de reconhecido;
  - `canPublish` falso com qualquer `erro`;
  - `ruleWarning`.
- [ ] **Step 2: Run** `pnpm --filter @aula-agente/web test -- price-tables`. Expected: FAIL.
- [ ] **Step 3: Implement** os helpers e as telas, conforme o esboço da spec 8.4 e com os componentes de UI que já existem (cards, tabela, abas, botões).
  - Aba Consórcio:
    - status da coleta (vermelho quando `stale`);
    - tabela de regras com edição em diálogo; o `site_bem` sai de um seletor pesquisável alimentado por `bens`, com a etiqueta TOP;
    - lista "Perguntados sem regra" com o botão "criar regra", que preenche o rótulo;
    - prazos por produto;
    - aviso da cota reduzida (textarea com os marcadores explicados);
    - "Testar" (preview), que mostra o JSON formatado de forma legível.
  - Aba Libera Cred:
    - vigente por programa;
    - "Subir PDF novo";
    - "Criar tabela à mão";
    - histórico;
    - revisão em grade editável com o PDF ao lado (iframe da URL assinada), alertas por linha com "está certo assim", condições, vigência, e "Publicar" desabilitado até `canPublish`.
- [ ] **Step 4: Run** os testes, `pnpm --filter @aula-agente/web typecheck` e `pnpm --filter @aula-agente/web lint`. Expected: PASS.
- [ ] **Step 5: Verificar no navegador** com o dev server, que hoje não tem `.claude/launch.json` (criar uma entrada `web` com `pnpm --filter @aula-agente/web dev`). Se não houver ambiente com banco local e migração aplicada, registrar no relatório que a verificação visual ficou pendente da migração.
- [ ] **Step 6: Commit** `feat(web): tela Tabelas de preço (consórcio e Libera Cred)`.

### Task 9: Runbook de ativação (documento, nada executado)

**Files:**
- Create: `docs/runbooks/2026-12-tabelas-de-preco-ativacao.md`

- [ ] **Step 1: Write the runbook**, com estas seções numeradas e na ordem:
  1. Aplicar a migração `20261203120000_price_tables.sql` manualmente no SQL Editor, depois de autorização. Conferir as 5 tabelas, as 2 funções, o bucket e a semente das regras.
  2. Deploy de API, worker e web, depois de autorização.
  3. O dono revisa regras, prazos e o aviso da cota reduzida, e publica a primeira tabela Libera Cred.
  4. Testar no Playground com as chaves ligadas só no rascunho: "CG 160 Titan em 60x", "carro de 38 mil", "Libera Cred da FZ25", "Bros 160" (deve oferecer o consultor).
  5. Backup do prompt de produção em arquivo, como `backup-prompt-mariana-AAAA-MM-DD.txt`.
  6. Troca no prompt de produção **e** em `agent_configs.knowledge.precos_notas`: os blocos que começam em `LIBERACRED — TABELA OFICIAL` e `CONSÓRCIO YAMAHA — TABELA VIGENTE`, até a linha `Consórcio: usar somente valores da linha correta…` inclusive, saem e entram no lugar o texto da seção 7 do runbook.
  7. O texto novo, exato, em português e com no máximo 12 linhas:
     - consórcio: sempre `consultarConsorcio`;
     - Libera Cred: sempre `consultarLiberaCred`;
     - nunca informar valor que a ferramenta não devolveu nem calcular parcela;
     - citar a coleta ou a data da tabela;
     - repassar o `aviso` da cota reduzida sem alterar;
     - em `sem_regra`, `bem_sem_vagas`, `indisponivel` ou `modelo_fora_do_programa`, não cotar e oferecer o consultor;
     - não citar grupo nem vagas sem o cliente perguntar;
     - avisar o reajuste quando `reajuste` for IPCA.
  8. Ligar `consult_consorcio` e `consult_liberacred` no `tools_config` publicado, depois de autorização, e acompanhar as 10 primeiras conversas com cotação.
  9. Rollback: desligar as duas chaves e restaurar o backup do passo 5.
- [ ] **Step 2: Commit** `docs: runbook de ativação das tabelas de preço`.
