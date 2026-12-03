import { apiFetch } from "@/lib/api";
import { parseBrNumber } from "@aula-agente/shared";
import type {
  ConsorcioQuote,
  ConsorcioRule,
  ConsorcioRuleInput,
  LiberaCredDraftUpdate,
  LiberaCredFlag,
  LiberaCredRow,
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

export function canPublish(table: LiberaCredTable): boolean {
  return table.status === "draft" && pendingFlags(table).length === 0;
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
export const previewConsorcio = (org: string, body: { modelo?: string; produto?: string; credito_desejado?: number; prazo?: number }): Promise<ConsorcioQuote> =>
  apiFetch(`${base(org)}/consorcio/preview`, json("POST", body));

export const listLiberaCred = (org: string): Promise<{ tables: LiberaCredTable[] }> => apiFetch(`${base(org)}/liberacred`);
export function importLiberaCredPdf(org: string, file: File): Promise<LiberaCredTable> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch(`${base(org)}/liberacred/import`, { method: "POST", body: form });
}
export const createManualDraft = (org: string, programa: string): Promise<LiberaCredTable> => apiFetch(`${base(org)}/liberacred/drafts`, json("POST", { programa }));
export const saveDraft = (org: string, id: string, body: LiberaCredDraftUpdate): Promise<LiberaCredTable> => apiFetch(`${base(org)}/liberacred/drafts/${id}`, json("PUT", body));
export const publishDraft = (org: string, id: string): Promise<LiberaCredTable> => apiFetch(`${base(org)}/liberacred/drafts/${id}/publish`, { method: "POST" });
export const getTablePdfUrl = (org: string, id: string): Promise<{ url: string }> => apiFetch(`${base(org)}/liberacred/${id}/pdf`);

export const errMsg = (e: unknown, fallback = "Não foi possível concluir. Tente de novo."): string => (e instanceof Error && e.message ? e.message : fallback);
