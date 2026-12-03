import { generateObject } from "ai";
import { getAdminClient, getAgentsByOrganization, getPublishedLiberaCredTables, getPriceTableSettings, recordAiUsageEvent } from "@aula-agente/database";
import { createModel, resolveApiKey, extractTokenUsage } from "@aula-agente/agent-runtime";
import { liberaCredExtractionSchema, checkLiberaCredDraft, type LiberaCredExtraction, type LiberaCredFlag } from "@aula-agente/shared";

export const NO_ANTHROPIC_AGENT_ERROR = "Nenhum agente Anthropic ativo para ler o PDF";

const INSTRUCTIONS = `Você está lendo o folder PDF da tabela Libera Cred do banco. Extraia todos os modelos e todas as linhas de entrada (cada combinação modelo + percentual de entrada é uma linha).
Regras:
- Devolva os números como número (ponto decimal, sem "R$" nem separador de milhar). Ex.: "29.842,20" vira 29842.2.
- Para cada linha: modelo, valor_base (valor do bem), entrada_pct (percentual de entrada), valor_entrada (valor da entrada em reais) e parcelas (objeto com o prazo em meses como chave e o valor da parcela como número, ex.: {"12": 946.64, "18": 637.23}).
- vigente_em: data da frase "Valores vigentes em", no formato AAAA-MM-DD. Se não achar, null.
- conditions_text: as regras de concessão que aparecem no rodapé, em texto corrido. Não inclua SAC, ouvidoria nem telefones.
- programa: "Libera Cred" seguido dos prazos encontrados (ex.: "Libera Cred 12x/18x").
- Não invente valores; se um campo não existir na linha, use null.`;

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
  const result = await (generate as any)({
    model,
    schema: liberaCredExtractionSchema,
    messages: [{ role: "user", content: [{ type: "text", text: INSTRUCTIONS }, { type: "file", data: params.pdf, mediaType: "application/pdf" }] }],
  });
  const extraction = liberaCredExtractionSchema.parse(result.object);

  const usage = extractTokenUsage(result.usage);
  await recordAiUsageEvent(db, {
    organizationId: params.organizationId,
    agentId: agent.id,
    source: "liberacred_import",
    model: agent.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
  }).catch((err: unknown) => console.error("[liberacred-import] failed to record ai_usage_event", err));

  const [published, settings] = await Promise.all([getPublishedLiberaCredTables(db, params.organizationId), getPriceTableSettings(db, params.organizationId)]);
  const previous = published.find((t) => t.programa === extraction.programa && t.vigente_em) ?? null;
  const flags = checkLiberaCredDraft(extraction, previous ? { vigente_em: previous.vigente_em!, rows: previous.rows } : null, settings.liberacred_change_alert_pct);
  return { extraction, flags };
}
