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
      targets: input.prazo ? [input.prazo] : (settings.consorcio_prazos[produto] ?? []),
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
      if (opts.recordUnmatched) {
        try {
          await recordUnmatchedConsorcioQuery(db, orgId, normalizeModelText(modelo));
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
      "Use os campos terminados em _fmt para falar valores. Se vier `parcela_reduzida_ate_contemplacao`, repasse o `aviso` ao cliente e nunca misture esses valores com os normais. " +
      "Se o cliente pedir um prazo específico, passe `prazo` (meses). Passe `modelo` para motos (ex.: \"CG 160 Titan\"); para carro ou imóvel passe `produto` e `credito_desejado`. " +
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
