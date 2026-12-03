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

export interface ReducedQuoteItem extends ConsorcioQuoteItem {
  credito_ate_contemplacao: number;
  credito_cheio: number;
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
    }
  | { status: "sem_regra" | "bem_sem_vagas" | "indisponivel"; coleta?: string };

export const DEFAULT_REDUCED_QUOTA_NOTICE =
  "Atenção: esta é uma cota com parcela reduzida até a contemplação. Até ser contemplado, o crédito considerado é de {credito_ate_contemplacao} (o crédito cheio do plano é {credito_cheio}). As condições depois da contemplação o consultor explica em detalhe.";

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
    .replaceAll("{credito_cheio}", formatBRL(v.credito_cheio));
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

/** Prazos escolhidos: um por alvo (mais próximo dentro da tolerância; empate = menor prazo). Sem alvos, o menor prazo. */
function pickRows(rows: ColetaCredito[], targets: number[], tolerance: number): ColetaCredito[] {
  const byPrazo = cheapestByPrazo(rows);
  const prazos = [...byPrazo.keys()].sort((a, b) => a - b);
  if (prazos.length === 0) return [];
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
  if (chosen.size === 0) chosen.add(prazos[0]!);
  return [...chosen].sort((a, b) => a - b).map((p) => byPrazo.get(p)!);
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
  return {
    ...toItem(r),
    credito_ate_contemplacao: r.valor_credito_efetivo ?? r.valor_credito,
    credito_cheio: r.valor_credito,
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
  },
): ConsorcioQuote {
  const mine = rows.filter((r) => r.bem === bem && r.vagas > 0);
  if (mine.length === 0) return { status: "bem_sem_vagas", coleta: opts.coletaLabel };

  const normal = mine.filter((r) => r.valor_credito_efetivo == null);
  const reduced = mine.filter((r) => r.valor_credito_efetivo != null);

  const itens = pickRows(normal, opts.targets, opts.toleranceMonths).map(toItem);
  const reducedItens = pickRows(reduced, opts.targets, opts.toleranceMonths).map(toReduced);
  // Reduzida sem alvos: todas, uma por prazo.
  const reducedAll =
    opts.targets.length === 0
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

  return {
    status: "ok",
    bem,
    produto: mine[0]!.produto,
    coleta: opts.coletaLabel,
    itens,
    menor_parcela,
    parcela_reduzida_ate_contemplacao,
    observacao: opts.observacao ?? null,
  };
}
