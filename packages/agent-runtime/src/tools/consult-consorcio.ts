import { tool, type Tool } from "ai";
import { z } from "zod";
import {
  getAdminClient,
  getPriceTableSettings,
  listConsorcioRules,
  recordUnmatchedConsorcioQuery,
  type SupabaseClient,
} from "@aula-agente/database";
import {
  buildConsorcioQuote,
  formatBRL,
  formatColetaLabel,
  isColetaStale,
  matchConsorcioRule,
  normalizeModelText,
  selectBensByCredit,
  type ConsorcioQuote,
} from "@aula-agente/shared";
import { getColetaSnapshot, type ColetaSnapshot } from "../price-tables/coleta-client.js";

const TOLERANCE_MONTHS = 3;
const MAX_OPTIONS = 3;
const DEFAULT_CREDIT_PRODUCT = "Automóveis";

/**
 * Texto que vai para consorcio_unmatched_queries: só o modelo, normalizado. Tira qualquer sequência de 5+ dígitos
 * (telefone, CPF...), mesmo separada por espaço, ponto, hífen ou parênteses. Um número de até 3 dígitos logo depois
 * de uma palavra e seguido de espaço (ex.: "xmax 300 11 98765-4321") é o número do modelo e fica; o resto sai.
 */
export function sanitizeUnmatchedModelText(text: string): string {
  const s = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const tokens = [...s.matchAll(/[a-z0-9]+/g)].map((m) => ({
    t: m[0],
    // Colado ao próximo número por ponto, hífen, barra ou parêntese (ex.: "123.456", "98765-4321").
    glued: /^[.\-()/]/.test(s.slice(m.index! + m[0].length)),
  }));
  const isNum = (i: number) => /^\d+$/.test(tokens[i]!.t);
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (!isNum(i)) {
      const semDigitos = tokens[i]!.t.replace(/\d{5,}/g, "");
      if (semDigitos) out.push(semDigitos);
      i++;
      continue;
    }
    let j = i;
    while (j < tokens.length && isNum(j)) j++;
    const run = tokens.slice(i, j);
    if (run.reduce((n, r) => n + r.t.length, 0) < 5) out.push(...run.map((r) => r.t));
    else if (out.length > 0 && run.length > 1 && run[0]!.t.length <= 3 && !run[0]!.glued) out.push(run[0]!.t);
    i = j;
  }
  return out.join(" ");
}

export type ConsorcioResult = ConsorcioQuote | { status: "ok_multi"; coleta: string; opcoes: ConsorcioQuote[] };

export async function resolveConsorcioQuote(
  db: SupabaseClient,
  orgId: string,
  input: { modelo?: string; produto?: string; credito_desejado?: number; prazo?: number },
  opts: { recordUnmatched: boolean; snapshot?: ColetaSnapshot | null },
): Promise<ConsorcioResult> {
  const snapshot = opts.snapshot === undefined ? await getColetaSnapshot() : opts.snapshot;
  const settings = await getPriceTableSettings(db, orgId);
  if (!snapshot) return { status: "indisponivel" };

  const coletaLabel = formatColetaLabel(snapshot.coletadoEm);
  if (isColetaStale(snapshot.lastSuccessAt, new Date().toISOString(), settings.consorcio_max_age_hours)) {
    return { status: "indisponivel", coleta: coletaLabel };
  }

  const quote = (bem: string, produto: string, observacao: string | null) =>
    buildConsorcioQuote(snapshot.rows, bem, {
      targets: settings.consorcio_prazos[produto] ?? [],
      prazoSolicitado: input.prazo,
      toleranceMonths: TOLERANCE_MONTHS,
      reducedNotice: settings.reduced_quota_notice,
      coletaLabel,
      observacao,
    });

  const modelo = input.modelo?.trim();
  if (modelo) {
    const rules = await listConsorcioRules(db, orgId, { activeOnly: true });
    const rule = matchConsorcioRule(rules, modelo);
    if (!rule) {
      const texto = sanitizeUnmatchedModelText(modelo);
      if (opts.recordUnmatched && texto) {
        try {
          await recordUnmatchedConsorcioQuery(db, orgId, texto);
        } catch (err) {
          console.error("[consultarConsorcio] falha ao registrar consulta sem regra:", err instanceof Error ? err.message : "erro");
        }
      }
      return { status: "sem_regra", coleta: coletaLabel };
    }
    return quote(rule.site_bem, rule.produto, rule.observacao);
  }

  if (typeof input.credito_desejado === "number" && input.credito_desejado > 0) {
    const produto = input.produto ?? DEFAULT_CREDIT_PRODUCT;
    const bens = selectBensByCredit(snapshot.rows, produto, input.credito_desejado, MAX_OPTIONS);
    const opcoes = bens.map((bem) => quote(bem, produto, null)).filter((q) => q.status === "ok");
    if (opcoes.length === 0) return { status: "bem_sem_vagas", coleta: coletaLabel };
    return { status: "ok_multi", coleta: coletaLabel, opcoes };
  }

  return { status: "sem_regra", coleta: coletaLabel };
}

// A MarIAna nunca formata dinheiro: cada valor sai também como texto "R$ 1.234,56".
function withFmt<T extends { parcela: number; valor_credito: number }>(item: T) {
  return { ...item, parcela_fmt: formatBRL(item.parcela), valor_credito_fmt: formatBRL(item.valor_credito) };
}

function decorate(q: ConsorcioResult): unknown {
  if (q.status === "ok_multi") return { ...q, opcoes: q.opcoes.map(decorate) };
  if (q.status !== "ok") return q;
  return {
    ...q,
    itens: q.itens.map(withFmt),
    menor_parcela: q.menor_parcela && withFmt(q.menor_parcela),
    parcela_reduzida_ate_contemplacao: q.parcela_reduzida_ate_contemplacao && {
      ...q.parcela_reduzida_ate_contemplacao,
      itens: q.parcela_reduzida_ate_contemplacao.itens.map((i) => ({
        ...withFmt(i),
        credito_ate_contemplacao_fmt: formatBRL(i.credito_ate_contemplacao),
        credito_cheio_fmt: formatBRL(i.credito_cheio),
      })),
    },
  };
}

export function createConsultConsorcioTool(params: { organizationId: string; sandbox?: boolean }): Tool {
  return tool({
    description:
      "Consulta as parcelas de consórcio na coleta diária do site de grupos. Use SEMPRE que o cliente pedir valor, parcela ou crédito de consórcio. " +
      "Nunca informe valor de consórcio que não tenha vindo deste retorno, e cite sempre o campo `coleta` (ex.: \"coleta de 02/12 às 08:14\"). " +
      "Use os campos terminados em _fmt para falar valores. Se vier `parcela_reduzida_ate_contemplacao`, repasse o `aviso` ao cliente e nunca misture esses valores com os normais; nesse bloco o `valor_credito` é o crédito até a contemplação, e o `credito_cheio` só vale depois de contemplado. " +
      "Se o cliente pedir um prazo específico, passe `prazo` (meses). Se vier `prazo_solicitado_disponivel: false`, diga que o prazo pedido não está disponível e mostre o prazo mais próximo que veio nos itens. Passe `modelo` para motos (ex.: \"CG 160 Titan\"); para carro ou imóvel passe `produto` e `credito_desejado`. " +
      "Se o status for `sem_regra`, `bem_sem_vagas` ou `indisponivel`, NÃO cote: diga que vai confirmar e ofereça o consultor.",
    inputSchema: z.object({
      modelo: z.string().optional().describe("Modelo falado pelo cliente, ex.: 'CG 160 Titan', 'Fazer 250'"),
      produto: z.enum(["Motocicletas", "Automóveis", "Imóveis", "Motor de popa", "Caminhões"]).optional(),
      prazo: z.number().int().positive().optional().describe("prazo: quando o cliente pedir um prazo específico, em meses (usa o mais próximo disponível)"),
      credito_desejado: z.number().positive().optional().describe("Crédito desejado em reais, para carro ou imóvel sem modelo"),
    }),
    execute: async (input) => {
      try {
        const result = await resolveConsorcioQuote(getAdminClient(), params.organizationId, input, { recordUnmatched: !params.sandbox });
        return decorate(result);
      } catch (err) {
        console.error("[consultarConsorcio] falha:", err instanceof Error ? err.message : "erro");
        return { status: "indisponivel" };
      }
    },
  });
}
