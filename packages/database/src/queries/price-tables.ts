import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_PRICE_TABLE_SETTINGS,
  type ConsorcioRule,
  type ConsorcioRuleInput,
  type LiberaCredDraftUpdate,
  type LiberaCredFlag,
  type LiberaCredRow,
  type LiberaCredValidityConfirmation,
  type PriceTableSettings,
} from "@aula-agente/shared";

const RULE_COLUMNS = "id, label, aliases, site_bem, produto, observacao, ativo";

export async function listConsorcioRules(db: SupabaseClient, orgId: string, opts: { activeOnly?: boolean } = {}): Promise<ConsorcioRule[]> {
  let q = db.from("consorcio_model_rules").select(RULE_COLUMNS).eq("organization_id", orgId);
  if (opts.activeOnly) q = q.eq("ativo", true);
  const { data, error } = await q.order("label");
  if (error) throw error;
  return (data ?? []) as ConsorcioRule[];
}

export async function insertConsorcioRule(db: SupabaseClient, orgId: string, input: ConsorcioRuleInput, userId: string): Promise<ConsorcioRule> {
  const { data, error } = await db
    .from("consorcio_model_rules")
    .insert({ ...input, organization_id: orgId, updated_by: userId, updated_at: new Date().toISOString() })
    .select(RULE_COLUMNS)
    .single();
  if (error) throw error;
  return data as ConsorcioRule;
}

export async function updateConsorcioRule(db: SupabaseClient, orgId: string, id: string, input: ConsorcioRuleInput, userId: string): Promise<ConsorcioRule> {
  const { data, error } = await db
    .from("consorcio_model_rules")
    .update({ ...input, updated_by: userId, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", id)
    .select(RULE_COLUMNS)
    .single();
  if (error) throw error;
  return data as ConsorcioRule;
}

export async function deleteConsorcioRule(db: SupabaseClient, orgId: string, id: string): Promise<void> {
  const { error } = await db.from("consorcio_model_rules").delete().eq("organization_id", orgId).eq("id", id);
  if (error) throw error;
}

const SETTINGS_COLUMNS = "consorcio_prazos, consorcio_max_age_hours, reduced_quota_notice, liberacred_change_alert_pct";

function pickSettings(row: Record<string, any>): PriceTableSettings {
  return {
    consorcio_prazos: row.consorcio_prazos,
    consorcio_max_age_hours: row.consorcio_max_age_hours,
    reduced_quota_notice: row.reduced_quota_notice,
    liberacred_change_alert_pct: Number(row.liberacred_change_alert_pct),
  };
}

export async function getPriceTableSettings(db: SupabaseClient, orgId: string): Promise<PriceTableSettings> {
  const { data, error } = await db.from("price_table_settings").select(SETTINGS_COLUMNS).eq("organization_id", orgId).maybeSingle();
  if (error) throw error;
  return data ? pickSettings(data) : structuredClone(DEFAULT_PRICE_TABLE_SETTINGS);
}

export async function upsertPriceTableSettings(db: SupabaseClient, orgId: string, s: PriceTableSettings, userId: string): Promise<PriceTableSettings> {
  const { data, error } = await db
    .from("price_table_settings")
    .upsert({ ...s, organization_id: orgId, updated_by: userId, updated_at: new Date().toISOString() }, { onConflict: "organization_id" })
    .select(SETTINGS_COLUMNS)
    .single();
  if (error) throw error;
  return pickSettings(data);
}

export async function recordUnmatchedConsorcioQuery(db: SupabaseClient, orgId: string, normalizedText: string): Promise<void> {
  const { error } = await db.rpc("record_consorcio_unmatched", { p_org: orgId, p_text: normalizedText.slice(0, 120) });
  if (error) throw error;
}

export async function listUnmatchedConsorcioQueries(db: SupabaseClient, orgId: string, limit: number): Promise<{ text: string; count: number; last_seen_at: string }[]> {
  const { data, error } = await db
    .from("consorcio_unmatched_queries")
    .select("text, occurrences, last_seen_at")
    .eq("organization_id", orgId)
    .order("occurrences", { ascending: false })
    .order("last_seen_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map((r: any) => ({ text: r.text, count: r.occurrences, last_seen_at: r.last_seen_at }));
}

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
  /** Confirmação de validade feita ao publicar (null quando não foi exigida). */
  validity_confirmed_by: string | null;
  validity_confirmed_at: string | null;
  validity_confirmation: LiberaCredValidityConfirmation | null;
  created_at: string;
  rows: LiberaCredRow[];
}

const TABLE_SELECT =
  "id, programa, status, vigente_em, conditions_text, source_pdf_path, extraction_flags, acknowledged_flags, published_at, validity_confirmed_by, validity_confirmed_at, validity_confirmation, created_at, liberacred_rows(modelo, valor_base, entrada_pct, valor_entrada, parcelas, ordem)";

function num(v: unknown): number | null {
  return v == null ? null : Number(v);
}

function toTable(row: any): LiberaCredTable {
  const { liberacred_rows, ...rest } = row;
  const rows: LiberaCredRow[] = [...(liberacred_rows ?? [])]
    .sort((a: any, b: any) => a.ordem - b.ordem)
    .map((r: any) => ({
      modelo: r.modelo,
      valor_base: num(r.valor_base),
      entrada_pct: num(r.entrada_pct),
      valor_entrada: num(r.valor_entrada),
      parcelas: Object.fromEntries(Object.entries(r.parcelas ?? {}).map(([k, v]) => [k, Number(v)])),
    }));
  return {
    ...rest,
    extraction_flags: rest.extraction_flags ?? [],
    acknowledged_flags: rest.acknowledged_flags ?? [],
    validity_confirmed_by: rest.validity_confirmed_by ?? null,
    validity_confirmed_at: rest.validity_confirmed_at ?? null,
    validity_confirmation: rest.validity_confirmation ?? null,
    rows,
  } as LiberaCredTable;
}

export async function listLiberaCredTables(db: SupabaseClient, orgId: string): Promise<LiberaCredTable[]> {
  const { data, error } = await db.from("liberacred_tables").select(TABLE_SELECT).eq("organization_id", orgId).order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map(toTable);
}

export async function getPublishedLiberaCredTables(db: SupabaseClient, orgId: string): Promise<LiberaCredTable[]> {
  const { data, error } = await db
    .from("liberacred_tables")
    .select(TABLE_SELECT)
    .eq("organization_id", orgId)
    .eq("status", "published")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map(toTable);
}

export async function getLiberaCredTable(db: SupabaseClient, orgId: string, id: string): Promise<LiberaCredTable | null> {
  const { data, error } = await db.from("liberacred_tables").select(TABLE_SELECT).eq("organization_id", orgId).eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? toTable(data) : null;
}

async function mustGetTable(db: SupabaseClient, orgId: string, id: string): Promise<LiberaCredTable> {
  const t = await getLiberaCredTable(db, orgId, id);
  if (!t) throw new Error("Tabela não encontrada");
  return t;
}

export async function createLiberaCredDraft(
  db: SupabaseClient,
  orgId: string,
  d: { programa: string; vigente_em: string | null; conditions_text: string; rows: LiberaCredRow[]; source_pdf_path: string | null; extraction_flags: LiberaCredFlag[] },
  userId: string,
): Promise<LiberaCredTable> {
  const { data, error } = await db.rpc("create_liberacred_draft", {
    p_org: orgId,
    p_programa: d.programa,
    p_vigente_em: d.vigente_em,
    p_conditions_text: d.conditions_text,
    p_source_pdf_path: d.source_pdf_path,
    p_extraction_flags: d.extraction_flags,
    p_rows: d.rows,
    p_user: userId,
  });
  if (error) throw error;
  return mustGetTable(db, orgId, data as string);
}

export async function replaceLiberaCredDraft(
  db: SupabaseClient,
  orgId: string,
  id: string,
  d: LiberaCredDraftUpdate & { extraction_flags: LiberaCredFlag[] },
): Promise<LiberaCredTable> {
  const { error } = await db.rpc("replace_liberacred_draft", {
    p_org: orgId,
    p_table: id,
    p_programa: d.programa,
    p_vigente_em: d.vigente_em,
    p_conditions_text: d.conditions_text,
    p_rows: d.rows,
    p_acknowledged_flags: d.acknowledged_flags,
    p_extraction_flags: d.extraction_flags,
  });
  if (error) throw error;
  return mustGetTable(db, orgId, id);
}

/** `confirmation`: confirmação de validade feita por `userId` neste ato (null quando não foi exigida); o banco grava quem e quando. */
export async function publishLiberaCredTable(
  db: SupabaseClient,
  orgId: string,
  id: string,
  userId: string,
  confirmation: LiberaCredValidityConfirmation | null = null,
): Promise<LiberaCredTable> {
  const { error } = await db.rpc("publish_liberacred_table", { p_org: orgId, p_table: id, p_user: userId, p_validity_confirmation: confirmation });
  if (error) throw error;
  return mustGetTable(db, orgId, id);
}

/**
 * Arquiva uma tabela publicada (a MarIAna deixa de cotar por ela). UPDATE guardado por organização e
 * status: devolve null quando nada mudou (outra organização, inexistente ou não publicada).
 */
export async function archiveLiberaCredTable(db: SupabaseClient, orgId: string, id: string): Promise<LiberaCredTable | null> {
  const { data, error } = await db
    .from("liberacred_tables")
    .update({ status: "archived" })
    .eq("organization_id", orgId)
    .eq("id", id)
    .eq("status", "published")
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return mustGetTable(db, orgId, id);
}
