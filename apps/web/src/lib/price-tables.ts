import { apiFetch } from "@/lib/api";
import {
  formatBRL,
  isLiberaCredTableExpired,
  isRealISODate,
  liberaCredTableValidUntil,
  liberaCredUploadDate,
  parseBrNumber,
  priceTableSettingsSchema,
} from "@aula-agente/shared";
import type {
  ConsorcioQuote,
  ConsorcioRule,
  ConsorcioRuleInput,
  LiberaCredDraftUpdate,
  LiberaCredFlag,
  LiberaCredRow,
  LiberaCredValidityConfirmation,
  PriceTableSettings,
} from "@aula-agente/shared";

// Mesmo formato devolvido por GET /liberacred (espelha LiberaCredTable de @aula-agente/database,
// definido aqui para a web não depender do pacote de banco).
export interface LiberaCredTable {
  id: string;
  programa: string;
  status: "draft" | "published" | "archived";
  vigente_em: string | null;
  conditions_text: string;
  source_pdf_path: string | null;
  extraction_flags: LiberaCredFlag[];
  acknowledged_flags: string[];
  published_at: string | null;
  validity_confirmed_by?: string | null;
  validity_confirmed_at?: string | null;
  validity_confirmation?: LiberaCredValidityConfirmation | null;
  created_at: string;
  rows: LiberaCredRow[];
}

export type RuleView = ConsorcioRule & { bem_no_site: boolean };
export interface SiteBem { produto: string; bem: string; valor_credito: number; top: boolean }
export interface UnmatchedQuery { text: string; count: number; last_seen_at: string }
export interface ConsorcioOverview {
  coleta: { coletado_em: string; last_success_at: string | null; stale: boolean } | null;
  settings: PriceTableSettings;
  rules: RuleView[];
  unmatched: UnmatchedQuery[];
  bens: SiteBem[];
}

// ---- Helpers puros ----

/** Erros (sempre) mais alertas ainda não reconhecidos. */
export function pendingFlags(table: LiberaCredTable): LiberaCredFlag[] {
  const ack = new Set(table.acknowledged_flags);
  return table.extraction_flags.filter((f) => f.level === "erro" || !ack.has(f.id));
}

/** Por que o botão Publicar está desligado (vazio = pode publicar). */
export function publishBlockers(table: LiberaCredTable): string[] {
  const out: string[] = [];
  if (table.rows.length === 0) out.push("Adicione ao menos uma linha e salve.");
  if (!table.vigente_em) out.push("Informe a data de vigência e salve.");
  const pending = pendingFlags(table).length;
  if (pending > 0) out.push(`${pending} pendência(s) nas conferências automáticas.`);
  return out;
}

export function canPublish(table: LiberaCredTable): boolean {
  return table.status === "draft" && publishBlockers(table).length === 0;
}

export const DEFAULT_PROGRAMA = "Libera Cred Yamaha 0 km";

/** Nome sugerido ao criar tabela à mão: o da única vigente, se houver só uma. */
export function defaultManualPrograma(published: Pick<LiberaCredTable, "programa">[]): string {
  const nomes = [...new Set(published.map((t) => t.programa))];
  return nomes.length === 1 ? nomes[0]! : DEFAULT_PROGRAMA;
}

/** Aviso quando o rascunho vai ficar vigente ao lado de outra tabela (programa diferente de todas as vigentes). */
export function programaWarning(programa: string, published: Pick<LiberaCredTable, "programa">[]): string | null {
  const nomes = [...new Set(published.map((t) => t.programa))];
  if (nomes.length === 0 || nomes.includes(programa.trim())) return null;
  if (nomes.length === 1) return `Já existe a tabela vigente '${nomes[0]}'. Esta vai ficar vigente junto; arquive a outra se ela foi substituída.`;
  const lista = nomes.map((n) => `'${n}'`);
  return `Já existem as tabelas vigentes ${lista.slice(0, -1).join(", ")} e ${lista[lista.length - 1]}. Esta vai ficar vigente junto; arquive a que foi substituída.`;
}

export function countModelos(rows: Pick<LiberaCredRow, "modelo">[]): number {
  return new Set(rows.map((r) => r.modelo)).size;
}

/** Coluna Crédito da prévia: na cota reduzida, o crédito até a contemplação e o cheio rotulado. */
export function formatCreditoCell(i: { valor_credito: number; credito_cheio?: number }): string {
  return i.credito_cheio == null ? formatBRL(i.valor_credito) : `${formatBRL(i.valor_credito)} (crédito cheio ${formatBRL(i.credito_cheio)})`;
}

export interface SettingsForm {
  prazos: Record<string, string>;
  maxAgeHours: string;
  alertPct: string;
  notice: string;
}

/** Valida o formulário de configurações (todos os campos editáveis) e monta o corpo do PUT. */
export function buildSettings(form: SettingsForm): { settings: PriceTableSettings } | { error: string } {
  const consorcio_prazos: Record<string, number[]> = {};
  for (const [p, txt] of Object.entries(form.prazos)) {
    const v = parsePrazos(txt);
    if (!v) return { error: `Prazos de ${p} inválidos. Use números inteiros separados por espaço.` };
    consorcio_prazos[p] = v;
  }
  const horas = form.maxAgeHours.trim();
  const maxAge = /^\d+$/.test(horas) ? Number(horas) : NaN;
  if (!Number.isInteger(maxAge) || maxAge < 1 || maxAge > 168) return { error: "Idade máxima da coleta inválida: use horas inteiras de 1 a 168." };
  const pct = parseBrNumber(form.alertPct);
  if (pct == null || pct <= 0) return { error: "Alerta de variação inválido: use um número maior que zero." };
  const candidate = { consorcio_prazos, consorcio_max_age_hours: maxAge, reduced_quota_notice: form.notice, liberacred_change_alert_pct: pct };
  const parsed = priceTableSettingsSchema.safeParse(candidate);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Confira as configurações informadas." };
  return { settings: parsed.data };
}

export function formatPrazos(p: number[]): string {
  return p.join(" ");
}

/** Inteiros positivos, sem repetir, em ordem crescente; texto inválido ou vazio → null. */
export function parsePrazos(s: string): number[] | null {
  const parts = s.split(/[\s,;]+/).filter(Boolean);
  if (parts.length === 0) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isSafeInteger(n) || n <= 0) return null;
    nums.push(n);
  }
  return [...new Set(nums)].sort((a, b) => a - b);
}

export function ruleWarning(rule: { bem_no_site: boolean }): string | null {
  return rule.bem_no_site ? null : "Bem não está mais no site";
}

/** "2026-01-08" → "08/01/2026" (sem passar por Date, para não deslocar o dia por fuso). */
export function formatDateBR(iso: string | null): string {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
}

export function formatDateTimeBR(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(d);
}

/** Regra pt-BR do shared: vírgula é decimal; "15.990" (ponto + 3 dígitos) é milhar; "12.5" é decimal. */
export function parseDecimal(s: string): number | null {
  return parseBrNumber(s);
}

export function formatDecimalBR(n: number | null): string {
  return n == null ? "" : String(n).replace(".", ",");
}

// ---- Chamadas à API ----

const base = (org: string) => `/organizations/${org}/price-tables`;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const getConsorcio = (org: string): Promise<ConsorcioOverview> => apiFetch(`${base(org)}/consorcio`);
export const createRule = (org: string, input: ConsorcioRuleInput): Promise<ConsorcioRule> => apiFetch(`${base(org)}/consorcio/rules`, json("POST", input));
export const updateRule = (org: string, id: string, input: ConsorcioRuleInput): Promise<ConsorcioRule> => apiFetch(`${base(org)}/consorcio/rules/${id}`, json("PATCH", input));
export const deleteRule = (org: string, id: string): Promise<null> => apiFetch(`${base(org)}/consorcio/rules/${id}`, { method: "DELETE" });
export const saveSettings = (org: string, s: PriceTableSettings): Promise<PriceTableSettings> => apiFetch(`${base(org)}/settings`, json("PUT", s));
export const previewConsorcio = (org: string, body: { modelo?: string; produto?: string; credito_desejado?: number; prazo?: number }): Promise<ConsorcioQuote | { status: "ambiguo"; coleta: string; modelos_possiveis: string[] }> =>
  apiFetch(`${base(org)}/consorcio/preview`, json("POST", body));

export const listLiberaCred = (org: string): Promise<{ tables: LiberaCredTable[]; max_age_days?: number }> => apiFetch(`${base(org)}/liberacred`);

/**
 * Validade de uma tabela para a MarIAna: conta a partir do dia em que a tabela foi enviada ao CRM (`created_at`;
 * publicar não renova). `until` = último dia em que vale; `expiredSince` = primeiro dia em que já não vale.
 * Sem vigência válida = invalida; vigência no futuro = ainda não vale. Rascunho ainda não salvo (sem envio) conta de hoje.
 */
export function liberaCredValidity(
  vigenteEm: string | null,
  createdAt: string | null,
  maxAgeDays: number,
  todayISO: string,
): { state: "vale" | "vencida" | "futura" | "invalida"; until: string | null; expiredSince: string | null } {
  if (!vigenteEm || !isRealISODate(vigenteEm)) return { state: "invalida", until: null, expiredSince: null };
  const enviada = liberaCredUploadDate(createdAt) ?? todayISO;
  const until = liberaCredTableValidUntil(enviada, maxAgeDays);
  const expiredSince = liberaCredTableValidUntil(until, 1);
  if (vigenteEm > todayISO) return { state: "futura", until, expiredSince };
  return { state: isLiberaCredTableExpired({ vigente_em: vigenteEm, created_at: createdAt ?? `${todayISO}T12:00:00Z` }, todayISO, maxAgeDays) ? "vencida" : "vale", until, expiredSince };
}

export function importLiberaCredPdf(org: string, file: File): Promise<LiberaCredTable> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch(`${base(org)}/liberacred/import`, { method: "POST", body: form });
}
export const createManualDraft = (org: string, programa: string): Promise<LiberaCredTable> => apiFetch(`${base(org)}/liberacred/drafts`, json("POST", { programa }));
export const saveDraft = (org: string, id: string, body: LiberaCredDraftUpdate): Promise<LiberaCredTable> => apiFetch(`${base(org)}/liberacred/drafts/${id}`, json("PUT", body));
export const archiveTable = (org: string, id: string): Promise<LiberaCredTable> => apiFetch(`${base(org)}/liberacred/${id}/archive`, { method: "POST" });
/** `confirmarValidade`: confirmação explícita do gestor (exigida para vigência antiga ou reenvio da mesma vigência). */
export const publishDraft = (org: string, id: string, confirmarValidade = false): Promise<LiberaCredTable> =>
  apiFetch(`${base(org)}/liberacred/drafts/${id}/publish`, json("POST", { confirmar_validade: confirmarValidade }));
export const getTablePdfUrl = (org: string, id: string): Promise<{ url: string }> => apiFetch(`${base(org)}/liberacred/${id}/pdf`);

export const errMsg = (e: unknown, fallback = "Não foi possível concluir. Tente de novo."): string => (e instanceof Error && e.message ? e.message : fallback);
