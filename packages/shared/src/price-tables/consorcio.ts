export interface ColetaCredito {
  produto: string;
  grupo: string;
  bem: string;
  valor_credito: number;
  valor_credito_efetivo: number | null;
  taxa_adm_pct: number;
  tipo_venda: string;
  prazo_contratado: number;
  vagas: number;
  parcela: number;
}

export interface ConsorcioRule {
  id: string;
  label: string;
  aliases: string[];
  site_bem: string;
  produto: string;
  observacao: string | null;
  ativo: boolean;
}

export interface ConsorcioQuoteItem {
  prazo: number;
  parcela: number;
  valor_credito: number;
  taxa_adm_pct: number;
  tipo_venda: string;
  grupo: string;
  vagas: number;
  reajuste: "IPCA" | null;
}

/** Na cota reduzida, valor_credito é o crédito considerado até a contemplação (igual a credito_ate_contemplacao). */
export interface ReducedQuoteItem extends ConsorcioQuoteItem {
  credito_ate_contemplacao: number;
  credito_cheio: number;
  /**
   * Proporção do crédito cheio que vale até a contemplação (ex.: 70 = 70%), calculada dos dois créditos devolvidos pelo
   * site. Não é desconto: é a parte do crédito considerada até contemplar.
   */
  percentual_ate_contemplacao: number;
}

export type ConsorcioQuote =
  | {
      status: "ok";
      bem: string;
      produto: string;
      coleta: string;
      itens: ConsorcioQuoteItem[];
      menor_parcela: ConsorcioQuoteItem | null;
      parcela_reduzida_ate_contemplacao: null | { aviso: string; itens: ReducedQuoteItem[] };
      observacao: string | null;
      /** Só vem quando o cliente pediu um prazo: false = nenhum prazo a até 3 meses do pedido; os itens trazem o mais próximo. */
      prazo_solicitado_disponivel?: boolean;
    }
  | { status: "sem_regra" | "bem_sem_vagas" | "indisponivel"; coleta?: string }
  /** Plano com sinal de parcela reduzida sem o crédito até a contemplação confirmado: sem valores, vai ao consultor. */
  | { status: "requer_consultor"; motivo: "cota_reduzida_sem_credito_confirmado"; coleta: string };

/**
 * Sinais de plano com parcela reduzida até a contemplação no site: tipo de venda "PARCELA REDUZIDA" ou terminado em
 * " PR" (ex.: "042 - SUPER GRUPO MASTER IPCA PR"), "reduzida/redutor/redução" no texto, ou o bem no formato
 * "(70% = R$ 21 MIL)", com percentual inteiro ou decimal, vírgula ou ponto ("72,5%", "72.5%"). Percentual solto no nome ("110% TOP", "FLUO - 70%", "50% - ARGO") NÃO é sinal: é plano de
 * crédito parcial ou majorado, e ali o crédito informado já é o crédito do plano.
 */
export function hasReducedInstallmentSignal(r: Pick<ColetaCredito, "bem" | "tipo_venda">): boolean {
  const reducao = /REDUZID|REDUTOR|REDU[CÇ][AÃ]O/i;
  return reducao.test(r.tipo_venda) || reducao.test(r.bem) || /\bPR$/i.test(r.tipo_venda.trim()) || /\(\s*\d{1,3}(?:[.,]\d+)?\s*%\s*=/.test(r.bem);
}

/** Crédito até a contemplação confirmado pelo site: número positivo e menor que o crédito cheio. */
export function isReducedCreditConfirmed(r: Pick<ColetaCredito, "valor_credito" | "valor_credito_efetivo">): boolean {
  const e = r.valor_credito_efetivo;
  return typeof e === "number" && Number.isFinite(e) && e > 0 && e < r.valor_credito;
}

export const DEFAULT_REDUCED_QUOTA_NOTICE =
  "Esta cota tem parcela reduzida até a contemplação. Até ser contemplado, o crédito considerado é de {credito_ate_contemplacao}, que corresponde a {percentual_ate_contemplacao} do crédito cheio de {credito_cheio}. Depois da contemplação vale o crédito cheio, e as condições dessa fase o consultor explica em detalhe.";

/**
 * Percentual do crédito cheio considerado até a contemplação, calculado só dos dois créditos, com até 1 casa
 * (26.600 de 38.000 → 70; 29.000 de 40.000 → 72,5). Quando o crédito até a contemplação é menor que o cheio, o
 * arredondamento nunca chega a 100 nem a 0 (37.990 de 38.000 → 99,9), para não apresentar o plano como integral.
 */
export function reducedCreditPercent(creditoAteContemplacao: number, creditoCheio: number): number {
  const arredondado = Math.round((creditoAteContemplacao / creditoCheio) * 1000) / 10;
  if (creditoAteContemplacao > 0 && creditoAteContemplacao < creditoCheio) return Math.min(99.9, Math.max(0.1, arredondado));
  return arredondado;
}

/** 70 → "70%"; 72.5 → "72,5%". */
export function formatPercentBR(n: number): string {
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(n)}%`;
}

export function normalizeModelText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function matchConsorcioRule(rules: ConsorcioRule[], text: string): ConsorcioRule | null {
  const textWords = new Set(normalizeModelText(text).split(" ").filter(Boolean));
  let best: ConsorcioRule | null = null;
  let bestScore = 0;
  for (const rule of rules) {
    if (!rule.ativo) continue;
    for (const candidate of [rule.label, ...rule.aliases]) {
      const words = normalizeModelText(candidate).split(" ").filter(Boolean);
      if (words.length === 0 || !words.every((w) => textWords.has(w))) continue;
      if (words.length > bestScore) {
        best = rule;
        bestScore = words.length;
      }
    }
  }
  return best;
}

/** Número que identifica modelo/versão (1 a 4 dígitos), exceto ano (1990–2039). */
export function isModelNumber(w: string): boolean {
  return /^\d{1,4}$/.test(w) && !/^(19[9]\d|20[0-3]\d)$/.test(w);
}

export type ConsorcioRuleMatch =
  | { kind: "unico"; rule: ConsorcioRule }
  | { kind: "ambiguo"; rules: ConsorcioRule[] }
  | { kind: "nenhum" };

/**
 * Casa o modelo falado com as regras ativas e detecta ambiguidade entre modelos ou versões.
 * - Regras "citadas": algum nome (rótulo ou apelido) tem todas as palavras no texto; vale o nome mais longo
 *   (empate entre regras diferentes = ambíguo, ex.: "Titan ou Fan").
 * - Regras "mais específicas que o texto": algum nome contém todas as palavras do texto que existem nas regras
 *   (ex.: "Factor 150" está dentro de "Factor 150 DX" e de "Factor 150 ED"; "Crosser" dentro de "Crosser S" e "Crosser Z").
 *   Só vale se o texto tiver ao menos uma palavra conhecida que não seja número.
 * Mais de uma regra distinta entre as duas listas = ambíguo: a MarIAna confirma com o cliente antes de cotar.
 */
export function resolveConsorcioRuleMatch(rules: ConsorcioRule[], text: string): ConsorcioRuleMatch {
  const words = (s: string) => normalizeModelText(s).split(" ").filter(Boolean);
  const active = rules.filter((r) => r.ativo);
  const textWords = new Set(words(text));
  const vocab = new Set(active.flatMap((r) => [r.label, ...r.aliases].flatMap(words)));
  const known = [...textWords].filter((w) => vocab.has(w));
  // Só número ("Bros 160" → "160") não basta para sugerir modelos: precisa de ao menos uma palavra conhecida.
  const canSuggest = known.some((w) => /[a-z]/.test(w));

  let bestScore = 0;
  let cited: ConsorcioRule[] = [];
  const specific: ConsorcioRule[] = [];
  for (const rule of active) {
    let score = 0;
    let isSpecific = false;
    for (const candidate of [rule.label, ...rule.aliases]) {
      const cw = words(candidate);
      if (cw.length === 0) continue;
      if (cw.every((w) => textWords.has(w))) score = Math.max(score, cw.length);
      if (canSuggest && known.every((w) => cw.includes(w))) isSpecific = true;
    }
    if (score > bestScore) {
      bestScore = score;
      cited = [rule];
    } else if (score > 0 && score === bestScore) {
      cited.push(rule);
    }
    if (isSpecific) specific.push(rule);
  }

  // Número de modelo dito pelo cliente ("Tracer 9", "XMAX 250", "Lander 300") tem de existir na regra (rótulo,
  // apelidos ou bem do site); senão é outro modelo e não pode ser cotado como se fosse o pedido. Ano não conta.
  const modelNumbers = [...textWords].filter(isModelNumber);
  const ruleHasNumbers = (r: ConsorcioRule) => {
    const ws = new Set([r.label, ...r.aliases, r.site_bem].flatMap(words));
    return modelNumbers.every((n) => ws.has(n));
  };
  const byId = new Map<string, ConsorcioRule>();
  for (const r of [...cited, ...specific]) if (ruleHasNumbers(r)) byId.set(r.id, r);
  const found = [...byId.values()];
  if (found.length === 0) return { kind: "nenhum" };
  if (found.length === 1) return { kind: "unico", rule: found[0]! };
  return { kind: "ambiguo", rules: found.sort((a, b) => a.label.localeCompare(b.label, "pt-BR")) };
}

export function formatBRL(n: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })
    .format(n)
    .replace(/[  ]/g, " ");
}

export function renderReducedNotice(
  template: string,
  v: { credito_ate_contemplacao: number; credito_cheio: number },
): string {
  return template
    .replaceAll("{credito_ate_contemplacao}", formatBRL(v.credito_ate_contemplacao))
    .replaceAll("{credito_cheio}", formatBRL(v.credito_cheio))
    .replaceAll("{percentual_ate_contemplacao}", formatPercentBR(reducedCreditPercent(v.credito_ate_contemplacao, v.credito_cheio)));
}

export function formatColetaLabel(coletadoEmISO: string): string {
  const parts = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(coletadoEmISO));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `coleta de ${get("day")}/${get("month")} às ${get("hour")}:${get("minute")}`;
}

export function isColetaStale(lastSuccessAtISO: string | null, nowISO: string, maxAgeHours: number): boolean {
  if (!lastSuccessAtISO) return true;
  const last = Date.parse(lastSuccessAtISO);
  const now = Date.parse(nowISO);
  if (Number.isNaN(last) || Number.isNaN(now)) return true;
  return now - last > maxAgeHours * 3_600_000;
}

export function selectBensByCredit(rows: ColetaCredito[], produto: string, credito: number, limit: number): string[] {
  const byBem = new Map<string, number>();
  for (const r of rows) {
    if (r.produto === produto && !byBem.has(r.bem)) byBem.set(r.bem, r.valor_credito);
  }
  return [...byBem.entries()]
    .sort((a, b) => Math.abs(a[1] - credito) - Math.abs(b[1] - credito) || a[1] - b[1])
    .slice(0, limit)
    .map(([bem]) => bem);
}

function cheapestByPrazo(rows: ColetaCredito[]): Map<number, ColetaCredito> {
  const m = new Map<number, ColetaCredito>();
  for (const r of rows) {
    const cur = m.get(r.prazo_contratado);
    if (!cur || r.parcela < cur.parcela) m.set(r.prazo_contratado, r);
  }
  return m;
}

/** Prazo disponível mais próximo do alvo (prazos em ordem crescente; empate = menor prazo). */
function nearestPrazo(prazos: number[], target: number): number {
  let best = prazos[0]!;
  for (const p of prazos) if (Math.abs(p - target) < Math.abs(best - target)) best = p;
  return best;
}

/**
 * Prazos escolhidos: um por alvo (mais próximo dentro da tolerância; empate = menor prazo).
 * Nenhum alvo dentro da tolerância: o prazo mais próximo do `fallbackTarget` (prazo pedido pelo cliente) ou, sem ele, o menor prazo.
 */
function pickRows(
  rows: ColetaCredito[],
  targets: number[],
  tolerance: number,
  fallbackTarget?: number,
): { rows: ColetaCredito[]; withinTolerance: boolean } {
  const byPrazo = cheapestByPrazo(rows);
  const prazos = [...byPrazo.keys()].sort((a, b) => a - b);
  if (prazos.length === 0) return { rows: [], withinTolerance: false };
  const chosen = new Set<number>();
  for (const t of targets) {
    let best: number | null = null;
    for (const p of prazos) {
      const d = Math.abs(p - t);
      if (d > tolerance) continue;
      if (best === null || d < Math.abs(best - t)) best = p;
    }
    if (best !== null) chosen.add(best);
  }
  const withinTolerance = chosen.size > 0;
  if (!withinTolerance) chosen.add(fallbackTarget != null ? nearestPrazo(prazos, fallbackTarget) : prazos[0]!);
  return { rows: [...chosen].sort((a, b) => a - b).map((p) => byPrazo.get(p)!), withinTolerance };
}

function toItem(r: ColetaCredito): ConsorcioQuoteItem {
  return {
    prazo: r.prazo_contratado,
    parcela: r.parcela,
    valor_credito: r.valor_credito,
    taxa_adm_pct: r.taxa_adm_pct,
    tipo_venda: r.tipo_venda,
    grupo: r.grupo,
    vagas: r.vagas,
    reajuste: r.tipo_venda.toUpperCase().includes("IPCA") ? "IPCA" : null,
  };
}

function toReduced(r: ColetaCredito): ReducedQuoteItem {
  const ateContemplacao = r.valor_credito_efetivo ?? r.valor_credito;
  return {
    ...toItem(r),
    // O campo genérico nunca carrega o crédito cheio: até a contemplação vale o efetivo.
    valor_credito: ateContemplacao,
    credito_ate_contemplacao: ateContemplacao,
    credito_cheio: r.valor_credito,
    percentual_ate_contemplacao: reducedCreditPercent(ateContemplacao, r.valor_credito),
  };
}

function cheapest(rows: ColetaCredito[]): ColetaCredito {
  return rows.reduce((a, b) => (b.parcela < a.parcela ? b : a));
}

export function buildConsorcioQuote(
  rows: ColetaCredito[],
  bem: string,
  opts: {
    targets: number[];
    toleranceMonths: number;
    reducedNotice: string;
    coletaLabel: string;
    observacao?: string | null;
    /** Prazo pedido pelo cliente: substitui os alvos e, se não houver prazo a até `toleranceMonths`, usa o mais próximo. */
    prazoSolicitado?: number;
  },
): ConsorcioQuote {
  const mine = rows.filter((r) => r.bem === bem && r.vagas > 0);
  if (mine.length === 0) return { status: "bem_sem_vagas", coleta: opts.coletaLabel };
  // Parece cota reduzida mas o site não confirmou o crédito até a contemplação: nunca vira cota normal; bloqueia o bem inteiro.
  if (mine.some((r) => (r.valor_credito_efetivo != null || hasReducedInstallmentSignal(r)) && !isReducedCreditConfirmed(r))) {
    return { status: "requer_consultor", motivo: "cota_reduzida_sem_credito_confirmado", coleta: opts.coletaLabel };
  }

  const normal = mine.filter((r) => r.valor_credito_efetivo == null);
  const reduced = mine.filter((r) => r.valor_credito_efetivo != null);

  const pedido = opts.prazoSolicitado;
  const targets = pedido != null ? [pedido] : opts.targets;
  const normalPick = pickRows(normal, targets, opts.toleranceMonths, pedido);
  const reducedPick = pickRows(reduced, targets, opts.toleranceMonths, pedido);
  const itens = normalPick.rows.map(toItem);
  const reducedItens = reducedPick.rows.map(toReduced);
  // Reduzida sem alvos: todas, uma por prazo.
  const reducedAll =
    targets.length === 0
      ? [...cheapestByPrazo(reduced).values()].sort((a, b) => a.prazo_contratado - b.prazo_contratado).map(toReduced)
      : reducedItens;

  // Cota reduzida nunca vira menor_parcela (o crédito cheio não vale até a contemplação).
  const menor_parcela: ConsorcioQuoteItem | null = normal.length > 0 ? toItem(cheapest(normal)) : null;

  const parcela_reduzida_ate_contemplacao =
    reduced.length === 0
      ? null
      : {
          aviso: renderReducedNotice(opts.reducedNotice, {
            credito_ate_contemplacao: reducedAll[0]!.credito_ate_contemplacao,
            credito_cheio: reducedAll[0]!.credito_cheio,
          }),
          itens: reducedAll,
        };

  const quote: ConsorcioQuote = {
    status: "ok",
    bem,
    produto: mine[0]!.produto,
    coleta: opts.coletaLabel,
    itens,
    menor_parcela,
    parcela_reduzida_ate_contemplacao,
    observacao: opts.observacao ?? null,
  };
  if (pedido != null) {
    // Disponível só se cada bloco com linhas achou um prazo dentro da tolerância.
    quote.prazo_solicitado_disponivel =
      (normal.length === 0 || normalPick.withinTolerance) && (reduced.length === 0 || reducedPick.withinTolerance);
  }
  return quote;
}
