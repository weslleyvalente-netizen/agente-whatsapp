import { generateObject } from "ai";
import { z } from "zod";
import { createModel } from "@aula-agente/agent-runtime";
import { getAdminClient, getPublishedLiberaCredTables, type LiberaCredTable } from "@aula-agente/database";
import { formatBRL, isLiberaCredTableOutdated, type LLMProvider } from "@aula-agente/shared";

export function buildLiberaCredSuggestionSystemPrompt(): string {
  return (
    "Você ajuda uma atendente de uma loja a retomar contato com um cliente que já recebeu " +
    "uma proposta de plano do LiberaCred, mas ainda não decidiu. Escreva uma mensagem curta " +
    "e natural, em português, para a ATENDENTE enviar manualmente — você não está enviando " +
    "nada ao cliente agora, só sugerindo o texto. Use APENAS valores, taxas e prazos que " +
    "aparecem literalmente na tabela fornecida — nunca calcule, estime ou " +
    "invente um número que não esteja escrito. Se o texto mencionar uma data de vigência da " +
    "tabela, extraia essa data em table_date_found_in_text no formato YYYY-MM-DD; se não " +
    "houver data explícita, deixe null. Se os trechos fornecidos não tiverem informação " +
    "suficiente sobre planos/valores do LiberaCred, responda com message=null e " +
    "table_found=false — nunca invente um plano genérico."
  );
}

// Never invents a value — this is what a task shows instead of a ready
// message whenever the table can't be confirmed fresh (item 5a).
export function buildOutdatedWarning(): string {
  return (
    "⚠️ Tabela de planos LiberaCred não encontrada ou desatualizada publicada no CRM " +
    "— confirme os valores manualmente antes de enviar qualquer proposta ao cliente."
  );
}

const suggestionSchema = z.object({
  message: z.string().nullable(),
  table_date_found_in_text: z.string().nullable(),
  table_found: z.boolean(),
});

export interface GenerateLiberaCredResumptionSuggestionParams {
  organizationId: string;
  agentId: string;
  provider: LLMProvider;
  model: string;
  apiKey: string;
  tableMaxAgeDays: number;
  todayISODate: string;
}

export interface LiberaCredSuggestionResult {
  description: string;
  outdated: boolean;
}

function formatISODateBR(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

function buildTablesPrompt(tables: LiberaCredTable[]): string {
  return tables
    .map((t) => {
      const header = `Programa ${t.programa} — tabela de ${formatISODateBR(t.vigente_em as string)}`;
      const lines = t.rows.map((r) => {
        const prazos = Object.entries(r.parcelas)
          .sort(([a], [b]) => Number(a) - Number(b))
          .map(([prazo, valor]) => `${prazo}x ${formatBRL(valor)}`)
          .join(", ");
        const entradaPct = r.entrada_pct != null ? `${r.entrada_pct}%` : "—";
        const entradaVal = r.valor_entrada != null ? formatBRL(r.valor_entrada) : "—";
        return `${r.modelo} | entrada ${entradaPct} | valor entrada ${entradaVal} | prazo: ${prazos || "—"}`;
      });
      const conditions = t.conditions_text ? `\nCondições: ${t.conditions_text}` : "";
      return `${header}\n${lines.join("\n")}${conditions}`;
    })
    .join("\n\n---\n\n");
}

// Builds the task description for a LiberaCred resumption suggestion — either
// a ready-to-copy message grounded in the tables the manager published in the
// CRM (never estimated), or a warning that no fresh table is available. Every
// failure mode (no published table, missing/old vigente_em, generation error,
// no table_found) falls back to the warning — only ever wrong in the safe
// direction. With several published tables, all go into the prompt, but the
// suggestion is only trusted if every one of them is within the max age.
export async function generateLiberaCredResumptionSuggestion(
  params: GenerateLiberaCredResumptionSuggestionParams
): Promise<LiberaCredSuggestionResult> {
  const db = getAdminClient();

  let tables: LiberaCredTable[] = [];
  try {
    tables = await getPublishedLiberaCredTables(db, params.organizationId);
  } catch (err) {
    console.error("LiberaCred resumption: reading published tables failed, treating table as not found:", err);
  }

  if (tables.length === 0) {
    return { description: buildOutdatedWarning(), outdated: true };
  }

  const dates = tables.map((t) => t.vigente_em);
  const anyOutdated = dates.some(
    (d) => !d || isLiberaCredTableOutdated(d, null, params.todayISODate, params.tableMaxAgeDays)
  );
  if (anyOutdated) {
    return { description: buildOutdatedWarning(), outdated: true };
  }
  const latestDate = (dates as string[]).reduce((a, b) => (a > b ? a : b));

  let suggestion: z.infer<typeof suggestionSchema>;
  try {
    const model = createModel(params.provider, params.model, params.apiKey);
    const result = await generateObject({
      model,
      schema: suggestionSchema,
      system: buildLiberaCredSuggestionSystemPrompt(),
      prompt: buildTablesPrompt(tables),
      abortSignal: AbortSignal.timeout(30_000),
    });
    suggestion = result.object;
  } catch (err) {
    console.error("LiberaCred resumption: message generation failed, treating table as not found:", err);
    return { description: buildOutdatedWarning(), outdated: true };
  }

  if (!suggestion.table_found || !suggestion.message) {
    return { description: buildOutdatedWarning(), outdated: true };
  }

  return {
    description: `${suggestion.message} (tabela vigente em ${formatISODateBR(latestDate)})`,
    outdated: false,
  };
}
