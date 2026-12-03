import { DEFAULT_LIBERA_CRED_RESUMPTION_CONFIG } from "./constants.js";
import { toISODateInTimeZone } from "./date.js";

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

/** Dia (AAAA-MM-DD, horário de Brasília) em que a tabela foi enviada ao CRM (`created_at`); data inválida = null. */
export function liberaCredUploadDate(createdAtISO: string | null): string | null {
  if (!createdAtISO) return null;
  const d = new Date(createdAtISO);
  return Number.isNaN(d.getTime()) ? null : toISODateInTimeZone(d);
}

/**
 * Validade de uma tabela Libera Cred publicada no CRM (decisão do dono em 03/12/2026): conta a partir do dia em que a
 * tabela foi ENVIADA ao CRM (`created_at`: upload do PDF ou criação manual), até `maxAgeDays` dias depois
 * (organizations.settings.libera_cred_table_max_age_days, padrão 30). Publicar não renova; só um envio novo começa
 * outra contagem. A vigência do documento continua obrigatória: sem vigência, data impossível ou vigência no futuro
 * (tabela que ainda não entrou em vigor, ou data lida errada) = não vale.
 */
export function isLiberaCredTableExpired(
  table: { vigente_em: string | null; created_at: string | null },
  todayISODate: string,
  maxAgeDays: number,
): boolean {
  const vig = table.vigente_em;
  if (!vig || !isRealISODate(vig) || vig > todayISODate) return true;
  const enviada = liberaCredUploadDate(table.created_at);
  if (!enviada || enviada > todayISODate) return true;
  return isLiberaCredTableOutdated(enviada, null, todayISODate, maxAgeDays);
}

/** AAAA-MM-DD que existe no calendário (31/02 não passa). */
export function isRealISODate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Data-base + `days` dias, em AAAA-MM-DD. Com o dia do envio e o limite: último dia em que a tabela ainda vale. */
export function liberaCredTableValidUntil(baseISODate: string, days: number): string {
  const d = new Date(`${baseISODate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const dataBR = (iso: string) => iso.split("-").reverse().join("/");

export interface LiberaCredValidityReason {
  id: "vigencia-antiga" | "reenvio";
  message: string;
}

/** O que o gestor confirma ao publicar e o que fica gravado em liberacred_tables.validity_confirmation. */
export interface LiberaCredValidityCheck {
  /** Data original do documento (vigência). */
  vigente_em: string | null;
  /** Dia do envio ao CRM (horário de Brasília). */
  enviada_em: string | null;
  /** Último dia em que a MarIAna pode cotar por esta tabela. */
  vale_ate: string | null;
  motivos: LiberaCredValidityReason[];
}

export interface LiberaCredValidityConfirmation extends LiberaCredValidityCheck {
  confirmado_por_nome: string;
}

/**
 * Proteções da validade contada do envio (decisão do dono em 03/12/2026): publicar exige a confirmação explícita do
 * gestor de que esta ainda é a tabela oficial do banco quando
 * - a vigência do documento tem mais de `maxAgeDays` dias na data do envio (PDF antigo); ou
 * - já houve tabela publicada (vigente ou arquivada) do mesmo programa com a mesma vigência (reenvio do mesmo documento),
 *   para que reenviar não renove a validade em silêncio.
 * Sem motivos = não exige confirmação.
 */
export function liberaCredValidityCheck(
  table: { id: string; programa: string; vigente_em: string | null; created_at: string | null },
  others: Array<{ id: string; programa: string; status: string; vigente_em: string | null; created_at: string | null }>,
  maxAgeDays: number,
): LiberaCredValidityCheck {
  const vig = table.vigente_em && isRealISODate(table.vigente_em) ? table.vigente_em : null;
  const enviada = liberaCredUploadDate(table.created_at);
  const check: LiberaCredValidityCheck = {
    vigente_em: table.vigente_em,
    enviada_em: enviada,
    vale_ate: enviada ? liberaCredTableValidUntil(enviada, maxAgeDays) : null,
    motivos: [],
  };
  if (!vig || !enviada) return check;

  if (isLiberaCredTableOutdated(vig, null, enviada, maxAgeDays)) {
    check.motivos.push({
      id: "vigencia-antiga",
      message: `A vigência do documento (${dataBR(vig)}) tem mais de ${maxAgeDays} dias na data do envio (${dataBR(enviada)}).`,
    });
  }

  const anteriores = others
    .filter((t) => t.id !== table.id && t.programa === table.programa && t.vigente_em === vig && (t.status === "published" || t.status === "archived"))
    .map((t) => liberaCredUploadDate(t.created_at))
    .filter((d): d is string => d != null)
    .sort();
  if (anteriores.length > 0) {
    check.motivos.push({
      id: "reenvio",
      message: `Já houve uma tabela "${table.programa}" com esta mesma vigência (${dataBR(vig)}), enviada em ${dataBR(anteriores[0]!)}. Publicar esta começa uma nova contagem de ${maxAgeDays} dias a partir de ${dataBR(enviada)}.`,
    });
  }
  return check;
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
