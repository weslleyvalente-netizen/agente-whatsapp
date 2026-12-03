import { tool, type Tool } from "ai";
import { z } from "zod";
import { getAdminClient, getPublishedLiberaCredTables } from "@aula-agente/database";
import { formatBRL, normalizeModelText, type LiberaCredRow } from "@aula-agente/shared";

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

interface ModelQuery {
  plain: Set<string>;
  joined: Set<string>;
}

// Casa se as palavras de um lado estão todas no outro, na forma normal ou com letra e número juntos.
// Não usa os apelidos das regras do consórcio: lá "Titan" aponta para a FZ15, e o Libera Cred é só Yamaha.
function matchesModel(rowModelo: string, q: ModelQuery): boolean {
  const plain = tokens(rowModelo);
  const joined = joinedTokens(rowModelo);
  return isSubset(q.plain, plain) || isSubset(plain, q.plain) || isSubset(q.joined, joined) || isSubset(joined, q.joined);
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
      "Respeite as `condicoes` do programa. Se o status for `modelo_nao_encontrado`, confira a lista `modelos_disponiveis` e chame de novo com o nome exato; " +
      "se o modelo não estiver na lista, NÃO cote e ofereça o consultor. Se o status for `indisponivel`, NÃO cote: diga que vai confirmar e ofereça o consultor.",
    inputSchema: z.object({
      modelo: z.string().optional().describe("Modelo falado pelo cliente, ex.: 'FZ25', 'Factor 150'. Sem modelo, devolve a tabela inteira."),
    }),
    execute: async ({ modelo }) => {
      try {
        const tables = await getPublishedLiberaCredTables(getAdminClient(), params.organizationId);
        if (tables.length === 0) return { status: "indisponivel" };
        const query = modelo?.trim() ? { plain: tokens(modelo), joined: joinedTokens(modelo) } : null;
        const programas = tables
          .map((t) => ({
            programa: t.programa,
            tabela: formatVigencia(t.vigente_em),
            condicoes: t.conditions_text,
            linhas: t.rows.filter((r) => !query || matchesModel(r.modelo, query)).map(formatRow),
          }))
          .filter((p) => p.linhas.length > 0);
        if (programas.length === 0) {
          if (!query) return { status: "indisponivel" };
          const modelos_disponiveis = [...new Set(tables.flatMap((t) => t.rows.map((r) => r.modelo)))];
          return { status: "modelo_nao_encontrado", modelos_disponiveis };
        }
        return { status: "ok", programas };
      } catch (err) {
        console.error("[consultarLiberaCred] falha:", err instanceof Error ? err.message : "erro");
        return { status: "indisponivel" };
      }
    },
  });
}
