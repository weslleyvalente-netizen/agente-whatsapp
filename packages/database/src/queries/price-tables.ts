import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_PRICE_TABLE_SETTINGS,
  type ConsorcioRule,
  type ConsorcioRuleInput,
  type LiberaCredDraftUpdate,
  type LiberaCredFlag,
  type LiberaCredRow,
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
  return data ? pickSettings(data) : { ...DEFAULT_PRICE_TABLE_SETTINGS };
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
  const { error } = await db.rpc("record_consorcio_unmatched", { p_org: orgId, p_text: normalizedText });
  if (error) throw error;
}

export async function listUnmatchedConsorcioQueries(db: SupabaseClient, orgId: string, limit: number): Promise<{ text: string; count: number; last_seen_at: string }[]> {
  const { data, error } = await db
    .from("consorcio_unmatched_queries")
    .select("text, count, last_seen_at")
    .eq("organization_id", orgId)
    .order("count", { ascending: false })
    .order("last_seen_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as { text: string; count: number; last_seen_at: string }[];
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
  created_at: string;
  rows: LiberaCredRow[];
}

const TABLE_SELECT =
  "id, programa, status, vigente_em, conditions_text, source_pdf_path, extraction_flags, acknowledged_flags, published_at, created_at, liberacred_rows(modelo, valor_base, entrada_pct, valor_entrada, parcelas, ordem)";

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
  return { ...rest, extraction_flags: rest.extraction_flags ?? [], acknowledged_flags: rest.acknowledged_flags ?? [], rows } as LiberaCredTable;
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

function rowsPayload(tableId: string, rows: LiberaCredRow[]) {
  return rows.map((r, i) => ({
    table_id: tableId,
    modelo: r.modelo,
    valor_base: r.valor_base,
    entrada_pct: r.entrada_pct,
    valor_entrada: r.valor_entrada,
    parcelas: r.parcelas,
    ordem: i,
  }));
}

export async function createLiberaCredDraft(
  db: SupabaseClient,
  orgId: string,
  d: { programa: string; vigente_em: string | null; conditions_text: string; rows: LiberaCredRow[]; source_pdf_path: string | null; extraction_flags: LiberaCredFlag[] },
  userId: string,
): Promise<LiberaCredTable> {
  const { data, error } = await db
    .from("liberacred_tables")
    .insert({
      organization_id: orgId,
      programa: d.programa,
      status: "draft",
      vigente_em: d.vigente_em,
      conditions_text: d.conditions_text,
      source_pdf_path: d.source_pdf_path,
      extraction_flags: d.extraction_flags,
      created_by: userId,
    })
    .select("id")
    .single();
  if (error) throw error;
  const id = (data as { id: string }).id;
  if (d.rows.length > 0) {
    const { error: rowsError } = await db.from("liberacred_rows").insert(rowsPayload(id, d.rows));
    if (rowsError) {
      // Sem linhas o rascunho não serve: remove para não deixar tabela vazia.
      await db.from("liberacred_tables").delete().eq("organization_id", orgId).eq("id", id);
      throw rowsError;
    }
  }
  return mustGetTable(db, orgId, id);
}

export async function replaceLiberaCredDraft(
  db: SupabaseClient,
  orgId: string,
  id: string,
  d: LiberaCredDraftUpdate & { extraction_flags: LiberaCredFlag[] },
): Promise<LiberaCredTable> {
  const current = await getLiberaCredTable(db, orgId, id);
  if (!current) throw new Error("Tabela não encontrada");
  if (current.status !== "draft") throw new Error("Tabela já publicada não pode ser editada");

  // Condição status = 'draft' no UPDATE: se alguém publicar no meio, nada é alterado.
  const { data: updated, error } = await db
    .from("liberacred_tables")
    .update({
      programa: d.programa,
      vigente_em: d.vigente_em,
      conditions_text: d.conditions_text,
      acknowledged_flags: d.acknowledged_flags,
      extraction_flags: d.extraction_flags,
    })
    .eq("organization_id", orgId)
    .eq("id", id)
    .eq("status", "draft")
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!updated) throw new Error("Tabela já publicada não pode ser editada");

  const { error: delError } = await db.from("liberacred_rows").delete().eq("table_id", id);
  if (delError) throw delError;
  if (d.rows.length > 0) {
    const { error: insError } = await db.from("liberacred_rows").insert(rowsPayload(id, d.rows));
    if (insError) throw insError;
  }
  return mustGetTable(db, orgId, id);
}

export async function publishLiberaCredTable(db: SupabaseClient, orgId: string, id: string, userId: string): Promise<LiberaCredTable> {
  const { error } = await db.rpc("publish_liberacred_table", { p_org: orgId, p_table: id, p_user: userId });
  if (error) throw error;
  return mustGetTable(db, orgId, id);
}
