import { tool, type Tool } from "ai";
import { z } from "zod";
import { getAdminClient, getOrganizationById, getPublishedLiberaCredTables } from "@aula-agente/database";
import {
  DEFAULT_LIBERA_CRED_RESUMPTION_CONFIG,
  formatBRL,
  isLiberaCredTableExpired,
  isModelNumber,
  normalizeModelText,
  toISODateInTimeZone,
  type LiberaCredRow,
} from "@aula-agente/shared";

function tokens(s: string): Set<string> {
  return new Set(normalizeModelText(s).split(" ").filter(Boolean));
}

/** Junta letra seguida de número separados por espaço ou hífen: "MT-03" / "mt 03" / "mt03" → "mt03"; "fz 25" → "fz25". */
function joinedTokens(s: string): Set<string> {
  const joined = normalizeModelText(s).replace(/([a-z]) (?=\d)/g, "$1");
  return new Set(joined.split(" ").filter(Boolean));
}

function isSubset(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0) return false;
  for (const t of a) if (!b.has(t)) return false;
  return true;
}

/**
 * Modelos da tabela que correspondem ao que o cliente falou. Primeiro compara as palavras como vieram; se nada casar,
 * compara com letra e número juntos ("MT-03" = "mt03"). Em cada forma:
 * - "citados": todas as palavras do modelo da tabela estão na fala; fica só o mais longo (o mais específico);
 * - "mais específicos que a fala": todas as palavras da fala estão no modelo da tabela ("Factor 150" → "Factor 150" e "Factor 150 DX").
 * Mais de um modelo distinto = ambíguo: a MarIAna confirma com o cliente antes de apresentar valores.
 * Número de modelo dito pelo cliente que não está no modelo da tabela ("Lander 300" × "Lander") não casa.
 */
export function matchLiberaCredModelos(modelos: string[], fala: string): string[] {
  for (const toSet of [tokens, joinedTokens]) {
    const q = toSet(fala);
    // Número de modelo da fala ("Lander 300") tem de estar no modelo da tabela; ano não conta.
    const numbers = [...q].filter(isModelNumber);
    let best = 0;
    let cited: string[] = [];
    const specific: string[] = [];
    for (const m of modelos) {
      const row = toSet(m);
      if (isSubset(row, q) && numbers.every((n) => row.has(n))) {
        if (row.size > best) {
          best = row.size;
          cited = [m];
        } else if (row.size === best) cited.push(m);
      }
      if (isSubset(q, row)) specific.push(m);
    }
    const found = [...new Set([...cited, ...specific])];
    if (found.length > 0) return found;
  }
  return [];
}

const fmt = (n: number | null) => (n == null ? null : formatBRL(n));

function formatRow(r: LiberaCredRow) {
  return {
    ...r,
    valor_base_fmt: fmt(r.valor_base),
    valor_entrada_fmt: fmt(r.valor_entrada),
    parcelas_fmt: Object.fromEntries(Object.entries(r.parcelas).map(([k, v]) => [k, formatBRL(v)])),
  };
}

function formatVigencia(iso: string | null): string {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `tabela de ${m[3]}/${m[2]}/${m[1]}` : "tabela sem data de vigência";
}

async function maxAgeDays(orgId: string): Promise<number> {
  try {
    const org = await getOrganizationById(getAdminClient(), orgId);
    const v = org?.settings?.libera_cred_table_max_age_days;
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  } catch (err) {
    console.error("[consultarLiberaCred] falha ao ler o limite de validade, usando o padrão:", err instanceof Error ? err.message : "erro");
  }
  return DEFAULT_LIBERA_CRED_RESUMPTION_CONFIG.table_max_age_days;
}

export function createConsultLiberaCredTool(params: { organizationId: string }): Tool {
  return tool({
    description:
      "Consulta a tabela oficial vigente do Libera Cred (entrada e parcelas por modelo). Use SEMPRE que o cliente perguntar valor de entrada ou parcela do Libera Cred. " +
      "Nunca informe valor do Libera Cred que não tenha vindo deste retorno, nem de tabela antiga, do histórico da conversa ou de memória; cite a `tabela` (data) e use os campos terminados em _fmt. " +
      "Respeite as `condicoes` do programa. Se o status for `ambiguo`, NÃO apresente valores: pergunte ao cliente qual destes modelos ele quer (`modelos_possiveis`) e consulte de novo com o nome escolhido. " +
      "Se o status for `modelo_nao_encontrado`, confira a lista `modelos_disponiveis` e chame de novo com o nome exato; se o modelo não estiver na lista, NÃO cote e ofereça o consultor. " +
      "Se o status for `indisponivel` (sem tabela publicada ou tabela vencida), NÃO cote: diga que vai confirmar os valores atualizados e ofereça o consultor.",
    inputSchema: z.object({
      modelo: z.string().optional().describe("Só o nome do modelo falado pelo cliente, sem prazo, valor ou quantidade, ex.: 'FZ25', 'Factor 150'. Sem modelo, devolve a tabela inteira."),
    }),
    execute: async ({ modelo }) => {
      try {
        const tables = await getPublishedLiberaCredTables(getAdminClient(), params.organizationId);
        if (tables.length === 0) return { status: "indisponivel" };
        const limit = await maxAgeDays(params.organizationId);
        const today = toISODateInTimeZone(new Date());
        // Só tabelas dentro da validade contada pela vigência do documento; publicar não renova a validade.
        const valid = tables.filter((t) => !isLiberaCredTableExpired(t.vigente_em, today, limit));
        if (valid.length === 0) return { status: "indisponivel", motivo: "tabela_vencida" };

        const fala = modelo?.trim();
        let escolhido: string | null = null;
        if (fala) {
          const allModelos = [...new Set(tables.flatMap((t) => t.rows.map((r) => r.modelo)))];
          const validModelos = [...new Set(valid.flatMap((t) => t.rows.map((r) => r.modelo)))];
          const found = matchLiberaCredModelos(validModelos, fala);
          if (found.length > 1) return { status: "ambiguo", modelos_possiveis: found };
          if (found.length === 0) {
            // O modelo só existe numa tabela vencida: não cota por ela.
            if (matchLiberaCredModelos(allModelos, fala).length > 0) return { status: "indisponivel", motivo: "tabela_vencida" };
            return { status: "modelo_nao_encontrado", modelos_disponiveis: validModelos };
          }
          escolhido = found[0]!;
        }

        const programas = valid
          .map((t) => ({
            programa: t.programa,
            tabela: formatVigencia(t.vigente_em),
            condicoes: t.conditions_text,
            linhas: t.rows.filter((r) => escolhido == null || r.modelo === escolhido).map(formatRow),
          }))
          .filter((p) => p.linhas.length > 0);
        if (programas.length === 0) return { status: "indisponivel" };
        return { status: "ok", programas };
      } catch (err) {
        console.error("[consultarLiberaCred] falha:", err instanceof Error ? err.message : "erro");
        return { status: "indisponivel" };
      }
    },
  });
}
