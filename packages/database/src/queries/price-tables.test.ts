import { describe, expect, it } from "vitest";
import { DEFAULT_PRICE_TABLE_SETTINGS } from "@aula-agente/shared";
import {
  getPriceTableSettings,
  publishLiberaCredTable,
  recordUnmatchedConsorcioQuery,
  replaceLiberaCredDraft,
  listLiberaCredTables,
} from "./price-tables.js";

// Cliente falso: cada from(tabela) devolve um construtor encadeável que registra as chamadas e
// resolve com a próxima resposta enfileirada para aquela tabela.
function fakeClient(responses: Record<string, Array<{ data?: unknown; error?: unknown }>> = {}, rpcResult: { data?: unknown; error?: unknown } = { data: null, error: null }) {
  const calls: Array<{ table: string; op: string; args: unknown[] }> = [];
  const rpcCalls: Array<{ fn: string; args: unknown }> = [];
  const client = {
    from(table: string) {
      const q: any = {};
      for (const op of ["select", "insert", "update", "upsert", "delete", "eq", "in", "order", "limit", "single", "maybeSingle"]) {
        q[op] = (...args: unknown[]) => {
          calls.push({ table, op, args });
          return q;
        };
      }
      q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        const next = responses[table]?.shift() ?? { data: null, error: null };
        return Promise.resolve({ data: next.data ?? null, error: next.error ?? null }).then(res, rej);
      };
      return q;
    },
    rpc(fn: string, args: unknown) {
      rpcCalls.push({ fn, args });
      return Promise.resolve({ data: rpcResult.data ?? null, error: rpcResult.error ?? null });
    },
  };
  return { client: client as never, calls, rpcCalls };
}

describe("getPriceTableSettings", () => {
  it("sem linha devolve os padrões", async () => {
    const { client } = fakeClient({ price_table_settings: [{ data: null }] });
    expect(await getPriceTableSettings(client, "org")).toEqual(DEFAULT_PRICE_TABLE_SETTINGS);
  });
  it("com linha devolve só os campos de configuração", async () => {
    const row = { organization_id: "org", consorcio_prazos: { Motocicletas: [12] }, consorcio_max_age_hours: 24, reduced_quota_notice: "texto longo o bastante", liberacred_change_alert_pct: 10, updated_by: "u", updated_at: "x" };
    const { client } = fakeClient({ price_table_settings: [{ data: row }] });
    expect(await getPriceTableSettings(client, "org")).toEqual({
      consorcio_prazos: { Motocicletas: [12] },
      consorcio_max_age_hours: 24,
      reduced_quota_notice: "texto longo o bastante",
      liberacred_change_alert_pct: 10,
    });
  });
});

describe("replaceLiberaCredDraft", () => {
  const d = { programa: "P", vigente_em: "2026-12-01", conditions_text: "c", rows: [], acknowledged_flags: [], extraction_flags: [] };
  it("recusa tabela já publicada e não altera nada", async () => {
    const { client, calls } = fakeClient({ liberacred_tables: [{ data: { id: "t", status: "published" } }] });
    await expect(replaceLiberaCredDraft(client, "org", "t", d)).rejects.toThrow("Tabela já publicada não pode ser editada");
    expect(calls.some((c) => c.op === "update" || c.op === "delete" || c.op === "insert")).toBe(false);
  });
  it("tabela inexistente lança erro", async () => {
    const { client } = fakeClient({ liberacred_tables: [{ data: null }] });
    await expect(replaceLiberaCredDraft(client, "org", "t", d)).rejects.toThrow("Tabela não encontrada");
  });
});

describe("publishLiberaCredTable", () => {
  it("chama a RPC publish_liberacred_table com org, tabela e usuário", async () => {
    const tableRow = { id: "t", programa: "P", status: "published", rows: [] };
    const { client, rpcCalls } = fakeClient({ liberacred_tables: [{ data: tableRow }] }, { data: "t" });
    const out = await publishLiberaCredTable(client, "org", "t", "user");
    expect(rpcCalls).toEqual([{ fn: "publish_liberacred_table", args: { p_org: "org", p_table: "t", p_user: "user" } }]);
    expect(out.id).toBe("t");
  });
  it("propaga o erro da RPC", async () => {
    const { client } = fakeClient({}, { error: new Error("Tabela não encontrada ou não está em rascunho") });
    await expect(publishLiberaCredTable(client, "org", "t", "user")).rejects.toThrow("não está em rascunho");
  });
});

describe("recordUnmatchedConsorcioQuery", () => {
  it("chama a RPC com o texto recebido", async () => {
    const { client, rpcCalls } = fakeClient();
    await recordUnmatchedConsorcioQuery(client, "org", "bros 160");
    expect(rpcCalls).toEqual([{ fn: "record_consorcio_unmatched", args: { p_org: "org", p_text: "bros 160" } }]);
  });
});

describe("listLiberaCredTables", () => {
  it("devolve as linhas ordenadas por ordem dentro de cada tabela", async () => {
    const t = { id: "t", programa: "P", status: "draft", liberacred_rows: [{ modelo: "B", ordem: 1 }, { modelo: "A", ordem: 0 }] };
    const { client } = fakeClient({ liberacred_tables: [{ data: [t] }] });
    const out = await listLiberaCredTables(client, "org");
    expect(out[0]!.rows.map((r) => r.modelo)).toEqual(["A", "B"]);
  });
});
