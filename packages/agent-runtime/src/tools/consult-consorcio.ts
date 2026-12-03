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
  formatPercentBR,
  isColetaStale,
  resolveConsorcioRuleMatch,
  normalizeModelText,
  selectBensByCredit,
  type ConsorcioQuote,
  type ReducedQuoteItem,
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

export type ConsorcioResult =
  | ConsorcioQuote
  | { status: "ok_multi"; coleta: string; opcoes: ConsorcioQuote[] }
  /** Mais de um modelo ou versão possível: sem valores, a MarIAna pergunta qual antes de cotar. */
  | { status: "ambiguo"; coleta: string; modelos_possiveis: string[] };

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
    const match = resolveConsorcioRuleMatch(rules, modelo);
    if (match.kind === "ambiguo") {
      return { status: "ambiguo", coleta: coletaLabel, modelos_possiveis: match.rules.map((r) => r.label) };
    }
    if (match.kind === "nenhum") {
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
    return quote(match.rule.site_bem, match.rule.produto, match.rule.observacao);
  }

  if (typeof input.credito_desejado === "number" && input.credito_desejado > 0) {
    const produto = input.produto ?? DEFAULT_CREDIT_PRODUCT;
    const bens = selectBensByCredit(snapshot.rows, produto, input.credito_desejado, MAX_OPTIONS);
    const quotes = bens.map((bem) => quote(bem, produto, null));
    // Uma opção com cota reduzida sem crédito confirmado bloqueia a cotação inteira (vai ao consultor).
    const bloqueio = quotes.find((q) => q.status === "requer_consultor");
    if (bloqueio) return bloqueio;
    const opcoes = quotes.filter((q) => q.status === "ok");
    if (opcoes.length === 0) return { status: "bem_sem_vagas", coleta: coletaLabel };
    return { status: "ok_multi", coleta: coletaLabel, opcoes };
  }

  return { status: "sem_regra", coleta: coletaLabel };
}

// A MarIAna nunca formata dinheiro: cada valor sai também como texto "R$ 1.234,56".
function withFmt<T extends { parcela: number; valor_credito: number }>(item: T) {
  return { ...item, parcela_fmt: formatBRL(item.parcela), valor_credito_fmt: formatBRL(item.valor_credito) };
}

/**
 * Na cota reduzida, o item sai SEM `valor_credito`/`valor_credito_fmt`: os únicos créditos são os de nome explícito,
 * `credito_ate_contemplacao` (o que vale até contemplar) e `credito_cheio` (só depois de contemplado).
 */
function reducedItem(i: ReducedQuoteItem) {
  const { valor_credito: _omit, ...rest } = i;
  return {
    ...rest,
    parcela_fmt: formatBRL(i.parcela),
    credito_ate_contemplacao_fmt: formatBRL(i.credito_ate_contemplacao),
    credito_cheio_fmt: formatBRL(i.credito_cheio),
    percentual_ate_contemplacao_fmt: formatPercentBR(i.percentual_ate_contemplacao),
  };
}

export function decorateConsorcioResult(q: ConsorcioResult): unknown {
  if (q.status === "ok_multi") return { ...q, opcoes: q.opcoes.map(decorateConsorcioResult) };
  if (q.status !== "ok") return q;
  return {
    ...q,
    itens: q.itens.map(withFmt),
    menor_parcela: q.menor_parcela && withFmt(q.menor_parcela),
    parcela_reduzida_ate_contemplacao: q.parcela_reduzida_ate_contemplacao && {
      ...q.parcela_reduzida_ate_contemplacao,
      itens: q.parcela_reduzida_ate_contemplacao.itens.map(reducedItem),
    },
  };
}

export function createConsultConsorcioTool(params: { organizationId: string; sandbox?: boolean }): Tool {
  return tool({
    description:
      "Consulta as parcelas de consórcio na coleta diária do site de grupos. Use SEMPRE que o cliente pedir valor, parcela ou crédito de consórcio. " +
      "Nunca informe valor de consórcio que não tenha vindo deste retorno (nem de tabela antiga, do histórico da conversa ou de memória), e cite sempre o campo `coleta` (ex.: \"coleta de 02/12 às 08:14\"). " +
      "Use os campos terminados em _fmt para falar valores. " +
      "Se vier `parcela_reduzida_ate_contemplacao`: é cota com parcela reduzida até a contemplação. Explique de forma comercial, natural e objetiva, com base no `aviso` e sem mudar nenhum valor nem percentual dele, e nunca misture esses valores com os normais. Diga sempre, juntos: " +
      "a parcela (`parcela_fmt`) é reduzida só até a contemplação; até ser contemplado o crédito é `credito_ate_contemplacao_fmt`, que corresponde a `percentual_ate_contemplacao_fmt` do crédito cheio (`credito_cheio_fmt`); e o crédito cheio só vale depois da contemplação. " +
      "O percentual é a parte do crédito cheio considerada até a contemplação: nunca o apresente como desconto. Isso não é plano de crédito parcial nem 110% TOP. Nunca apresente o crédito cheio como disponível antes da contemplação. " +
      "Nunca calcule, estime nem informe a parcela depois da contemplação (este retorno não traz esse valor): diga que o consultor explica as condições dessa fase. " +
      "Se o status for `ambiguo`, NÃO apresente valores: pergunte ao cliente qual destes modelos ele quer (`modelos_possiveis`) e consulte de novo com o escolhido. " +
      "Se o cliente pedir um prazo específico, passe `prazo` (meses). Se vier `prazo_solicitado_disponivel: false`, diga que o prazo pedido não está disponível e mostre o prazo mais próximo que veio nos itens. Passe `modelo` para motos (ex.: \"CG 160 Titan\"); para carro ou imóvel passe `produto` e `credito_desejado`. " +
      "Se o status for `requer_consultor`, NÃO informe nenhum valor (nem parcela nem crédito, nem de outra fonte): diga que esse plano precisa ser confirmado por um consultor e encaminhe para o atendimento humano (requestHuman). " +
      "Se o status for `sem_regra`, `bem_sem_vagas` ou `indisponivel`, NÃO cote: diga que vai confirmar e ofereça o consultor.",
    inputSchema: z.object({
      modelo: z.string().optional().describe("Só o nome do modelo falado pelo cliente, sem prazo, valor ou quantidade, ex.: 'CG 160 Titan', 'Fazer 250'. O prazo vai em `prazo`."),
      produto: z.enum(["Motocicletas", "Automóveis", "Imóveis", "Motor de popa", "Caminhões"]).optional(),
      prazo: z.number().int().positive().optional().describe("prazo: quando o cliente pedir um prazo específico, em meses (usa o mais próximo disponível)"),
      credito_desejado: z.number().positive().optional().describe("Crédito desejado em reais, para carro ou imóvel sem modelo"),
    }),
    execute: async (input) => {
      try {
        const result = await resolveConsorcioQuote(getAdminClient(), params.organizationId, input, { recordUnmatched: !params.sandbox });
        return decorateConsorcioResult(result);
      } catch (err) {
        console.error("[consultarConsorcio] falha:", err instanceof Error ? err.message : "erro");
        return { status: "indisponivel" };
      }
    },
  });
}
