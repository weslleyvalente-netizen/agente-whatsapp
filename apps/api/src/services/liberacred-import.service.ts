import { generateObject } from "ai";
import { getAdminClient, getAgentsByOrganization, getPublishedLiberaCredTables, getPriceTableSettings, recordAiUsageEvent } from "@aula-agente/database";
import { createModel, resolveApiKey, extractTokenUsage } from "@aula-agente/agent-runtime";
import { liberaCredExtractionSchema, checkLiberaCredDraft, normalizeModelText, type LiberaCredExtraction, type LiberaCredFlag } from "@aula-agente/shared";

export const NO_ANTHROPIC_AGENT_ERROR = "Nenhum agente Anthropic ativo para ler o PDF";

const INSTRUCTIONS = `Você está lendo o folder PDF da tabela Libera Cred do banco. Extraia todos os modelos e todas as linhas de entrada (cada combinação modelo + percentual de entrada é uma linha).
Regras:
- Devolva os números como número (ponto decimal, sem "R$" nem separador de milhar). Ex.: "29.842,20" vira 29842.2.
- Para cada linha: modelo, valor_base (valor do bem), entrada_pct (percentual de entrada), valor_entrada (valor da entrada em reais) e parcelas (objeto com o prazo em meses como chave e o valor da parcela como número, ex.: {"12": 946.64, "18": 637.23}).
- vigente_em: data da frase "Valores vigentes em", no formato AAAA-MM-DD. Se não achar, null.
- conditions_text: as regras de concessão que aparecem no rodapé, em texto corrido. Não inclua SAC, ouvidoria nem telefones.
- programa: "Libera Cred" seguido dos prazos encontrados (ex.: "Libera Cred 12x/18x").
- Não invente valores; se um campo não existir na linha, use null.`;

export function normalizeVigencia(v: string | null | undefined): string | null {
  if (!v) return null;
  const t = v.trim();
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
  const iso = br ? `${br[3]}-${br[2]}-${br[1]}` : t;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

/**
 * Com exatamente uma tabela publicada, um programa lido pela IA que fala em "Libera Cred" vira o nome da publicada:
 * um nome um pouco diferente ("Libera Cred 12x e 18x") deixaria duas tabelas vigentes e as conferências sem comparação.
 */
export function defaultPrograma(aiPrograma: string, publishedProgramas: string[]): string {
  const unicos = [...new Set(publishedProgramas)];
  if (unicos.length !== 1) return aiPrograma;
  const n = normalizeModelText(aiPrograma);
  return n.includes("libera cred") || n.replace(/ /g, "").includes("liberacred") ? unicos[0]! : aiPrograma;
}

export async function extractLiberaCredFromPdf(params: {
  pdf: Buffer;
  organizationId: string;
  generate?: typeof generateObject;
}): Promise<{ extraction: LiberaCredExtraction; flags: LiberaCredFlag[] }> {
  const db = getAdminClient();
  const generate = params.generate ?? generateObject;
  const agents = await getAgentsByOrganization(db, params.organizationId);
  const agent = agents
    .filter((a) => a.provider === "anthropic" && a.is_active)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0];
  if (!agent) throw new Error(NO_ANTHROPIC_AGENT_ERROR);

  const apiKey = await resolveApiKey(params.organizationId, agent.provider);
  const model = createModel(agent.provider, agent.model, apiKey);
  const record = (u: unknown) => {
    const usage = extractTokenUsage(u as any);
    return recordAiUsageEvent(db, {
      organizationId: params.organizationId,
      agentId: agent.id,
      source: "liberacred_import",
      model: agent.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
    }).catch((err: unknown) => console.error("[liberacred-import] failed to record ai_usage_event", err));
  };
  let result: any;
  try {
    result = await (generate as any)({
      model,
      schema: liberaCredExtractionSchema,
      abortSignal: AbortSignal.timeout(120_000),
      messages: [{ role: "user", content: [{ type: "text", text: INSTRUCTIONS }, { type: "file", data: params.pdf, mediaType: "application/pdf" }] }],
    });
  } catch (err) {
    const failedUsage = (err as { usage?: unknown } | null)?.usage;
    if (failedUsage) await record(failedUsage);
    throw err;
  }
  await record(result.usage);
  const parsed = liberaCredExtractionSchema.parse(result.object);
  const [published, settings] = await Promise.all([getPublishedLiberaCredTables(db, params.organizationId), getPriceTableSettings(db, params.organizationId)]);
  const aiPrograma = parsed.programa.trim().slice(0, 120) || "Libera Cred";
  const extraction: LiberaCredExtraction = {
    ...parsed,
    programa: defaultPrograma(aiPrograma, published.map((t) => t.programa)),
    vigente_em: normalizeVigencia(parsed.vigente_em),
  };

  const previous = published.find((t) => t.programa === extraction.programa && t.vigente_em) ?? null;
  const flags = checkLiberaCredDraft(extraction, previous ? { vigente_em: previous.vigente_em!, rows: previous.rows } : null, settings.liberacred_change_alert_pct);
  return { extraction, flags };
}
