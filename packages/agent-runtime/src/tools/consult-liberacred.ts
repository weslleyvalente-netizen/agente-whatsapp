import { tool, type Tool } from "ai";
import { z } from "zod";
import { getAdminClient, getPublishedLiberaCredTables } from "@aula-agente/database";
import { formatBRL, normalizeModelText, type LiberaCredRow } from "@aula-agente/shared";

function tokens(s: string): Set<string> {
  return new Set(normalizeModelText(s).split(" ").filter(Boolean));
}

function isSubset(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0) return false;
  for (const t of a) if (!b.has(t)) return false;
  return true;
}

function matchesModel(rowModelo: string, query: Set<string>): boolean {
  const m = tokens(rowModelo);
  return isSubset(query, m) || isSubset(m, query);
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

export function createConsultLiberaCredTool(params: { organizationId: string }): Tool {
  return tool({
    description:
      "Consulta a tabela oficial vigente do Libera Cred (entrada e parcelas por modelo). Use SEMPRE que o cliente perguntar valor de entrada ou parcela do Libera Cred. " +
      "Nunca informe valor do Libera Cred que não tenha vindo deste retorno; cite a `tabela` (data) e use os campos terminados em _fmt. " +
      "Respeite as `condicoes` do programa. Se o status for `modelo_fora_do_programa` ou `indisponivel`, NÃO cote: diga que vai confirmar e ofereça o consultor.",
    inputSchema: z.object({
      modelo: z.string().optional().describe("Modelo falado pelo cliente, ex.: 'FZ25', 'Factor 150'. Sem modelo, devolve a tabela inteira."),
    }),
    execute: async ({ modelo }) => {
      try {
        const tables = await getPublishedLiberaCredTables(getAdminClient(), params.organizationId);
        if (tables.length === 0) return { status: "indisponivel" };
        const query = modelo?.trim() ? tokens(modelo) : null;
        const programas = tables
          .map((t) => ({
            programa: t.programa,
            tabela: formatVigencia(t.vigente_em),
            condicoes: t.conditions_text,
            linhas: t.rows.filter((r) => !query || matchesModel(r.modelo, query)).map(formatRow),
          }))
          .filter((p) => p.linhas.length > 0);
        if (programas.length === 0) return { status: query ? "modelo_fora_do_programa" : "indisponivel" };
        return { status: "ok", programas };
      } catch (err) {
        console.error("[consultarLiberaCred] falha:", err instanceof Error ? err.message : "erro");
        return { status: "indisponivel" };
      }
    },
  });
}
