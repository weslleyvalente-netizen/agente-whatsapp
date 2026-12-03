import { DEFAULT_LIBERA_CRED_RESUMPTION_CONFIG } from "./constants.js";

// Decides whether a LiberaCred plan-table document is stale, preferring the
// vigency date the LLM extracted from the table's own text (tableDateISO)
// over the source document's upload/edit date (documentUpdatedAtISO) — the
// text's own stated date is the real "data da tabela"; the document's
// updated_at is only a fallback when the text doesn't say. No date at all
// (neither found) is treated as outdated — never assume freshness.
export function isLiberaCredTableOutdated(
  tableDateISO: string | null,
  documentUpdatedAtISO: string | null,
  todayISODate: string,
  maxAgeDays: number
): boolean {
  const referenceDate = tableDateISO ?? documentUpdatedAtISO;
  if (!referenceDate) return true;

  const ageMs = new Date(todayISODate).getTime() - new Date(referenceDate).getTime();
  const ageDays = ageMs / (24 * 60 * 60 * 1000);
  return ageDays > maxAgeDays;
}

/**
 * Validade de uma tabela Libera Cred publicada no CRM. Conta SÓ a partir da data de vigência do documento
 * (`vigente_em`, a data impressa no PDF e confirmada pelo dono): publicar ou republicar no CRM nunca renova a
 * validade de uma tabela antiga. Sem vigência, data impossível ou vigência no futuro = não vale. `maxAgeDays` é o limite configurado
 * (organizations.settings.libera_cred_table_max_age_days, padrão 30).
 */
export function isLiberaCredTableExpired(vigenteEmISO: string | null, todayISODate: string, maxAgeDays: number): boolean {
  if (!vigenteEmISO || !isRealISODate(vigenteEmISO)) return true;
  // Vigência no futuro (tabela que ainda não entrou em vigor, ou data digitada/lida errada): ainda não vale.
  if (vigenteEmISO > todayISODate) return true;
  return isLiberaCredTableOutdated(vigenteEmISO, null, todayISODate, maxAgeDays);
}

/** AAAA-MM-DD que existe no calendário (31/02 não passa). */
export function isRealISODate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Data a partir da qual a tabela deixa de valer para a MarIAna (vigente_em + maxAgeDays), em AAAA-MM-DD. */
export function liberaCredTableValidUntil(vigenteEmISO: string, maxAgeDays: number): string {
  const d = new Date(`${vigenteEmISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + maxAgeDays);
  return d.toISOString().slice(0, 10);
}

export type LiberaCredCadenceAction = "none" | "create" | "escalate" | "suggest_lost";

export interface LiberaCredCadenceParams {
  daysStalled: number;
  hasOpenResumptionTask: boolean;
  // Derived by the caller from this opportunity's task_events — same
  // idempotency principle as decideFollowupStage's stage1AlreadySent: never
  // re-fire a step that already happened for the current open task.
  escalateAlreadySent: boolean;
  suggestLostAlreadyLogged: boolean;
  createAfterDays?: number;
  escalateAfterDays?: number;
}

export function resolveLiberaCredCadenceStage(params: LiberaCredCadenceParams): LiberaCredCadenceAction {
  const createAfterDays = params.createAfterDays ?? DEFAULT_LIBERA_CRED_RESUMPTION_CONFIG.create_after_days;
  const escalateAfterDays = params.escalateAfterDays ?? DEFAULT_LIBERA_CRED_RESUMPTION_CONFIG.escalate_after_days;

  if (!params.hasOpenResumptionTask) {
    return params.daysStalled >= createAfterDays ? "create" : "none";
  }

  if (params.daysStalled < escalateAfterDays) return "none";
  if (!params.escalateAlreadySent) return "escalate";
  if (!params.suggestLostAlreadyLogged) return "suggest_lost";
  return "none";
}
