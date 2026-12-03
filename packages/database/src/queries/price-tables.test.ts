import { describe, expect, it } from "vitest";
import { DEFAULT_PRICE_TABLE_SETTINGS } from "@aula-agente/shared";
import {
  archiveLiberaCredTable,
  getPriceTableSettings,
  publishLiberaCredTable,
  recordUnmatchedConsorcioQuery,
  replaceLiberaCredDraft,
  listLiberaCredTables,
  createLiberaCredDraft,
  listUnmatchedConsorcioQueries,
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
  const d = { programa: "P", vigente_em: "2026-12-01", conditions_text: "c", rows: [], acknowledged_flags: ["a"], extraction_flags: [] };
  it("chama a RPC atômica replace_liberacred_draft e relê a tabela", async () => {
    const { client, rpcCalls } = fakeClient({ liberacred_tables: [{ data: { id: "t", status: "draft", liberacred_rows: [] } }] }, { data: "t" });
    const out = await replaceLiberaCredDraft(client, "org", "t", d);
    expect(rpcCalls[0]!.fn).toBe("replace_liberacred_draft");
    expect(rpcCalls[0]!.args).toMatchObject({ p_org: "org", p_table: "t", p_programa: "P", p_acknowledged_flags: ["a"] });
    expect(out.id).toBe("t");
  });
  it("tabela já publicada: propaga o erro e não altera nada fora da RPC", async () => {
    const { client, calls } = fakeClient({}, { error: new Error("Tabela já publicada não pode ser editada") });
    await expect(replaceLiberaCredDraft(client, "org", "t", d)).rejects.toThrow("Tabela já publicada não pode ser editada");
    expect(calls.some((c) => c.op === "update" || c.op === "delete" || c.op === "insert")).toBe(false);
  });
});

describe("createLiberaCredDraft", () => {
  it("cria pela RPC atômica create_liberacred_draft", async () => {
    const { client, rpcCalls } = fakeClient({ liberacred_tables: [{ data: { id: "n", status: "draft", liberacred_rows: [] } }] }, { data: "n" });
    const out = await createLiberaCredDraft(client, "org", { programa: "P", vigente_em: null, conditions_text: "", rows: [], source_pdf_path: null, extraction_flags: [] }, "u");
    expect(rpcCalls[0]!.fn).toBe("create_liberacred_draft");
    expect(rpcCalls[0]!.args).toMatchObject({ p_org: "org", p_user: "u" });
    expect(out.id).toBe("n");
  });
});

describe("publishLiberaCredTable", () => {
  it("chama a RPC publish_liberacred_table com org, tabela e usuário", async () => {
    const tableRow = { id: "t", programa: "P", status: "published", rows: [] };
    const { client, rpcCalls } = fakeClient({ liberacred_tables: [{ data: tableRow }] }, { data: "t" });
    const out = await publishLiberaCredTable(client, "org", "t", "user");
    expect(rpcCalls).toEqual([{ fn: "publish_liberacred_table", args: { p_org: "org", p_table: "t", p_user: "user", p_validity_confirmation: null } }]);
    expect(out.id).toBe("t");
  });
  it("propaga o erro da RPC", async () => {
    const { client } = fakeClient({}, { error: new Error("Tabela não encontrada ou não está em rascunho") });
    await expect(publishLiberaCredTable(client, "org", "t", "user")).rejects.toThrow("não está em rascunho");
  });
  it("passa a confirmação de validade feita no ato de publicar", async () => {
    const conf = { vigente_em: "2026-09-23", enviada_em: "2026-12-03", vale_ate: "2027-01-02", motivos: [{ id: "vigencia-antiga" as const, message: "m" }], confirmado_por_nome: "Gestor" };
    const tableRow = { id: "t", programa: "P", status: "published", validity_confirmation: conf, rows: [] };
    const { client, rpcCalls } = fakeClient({ liberacred_tables: [{ data: tableRow }] }, { data: "t" });
    const out = await publishLiberaCredTable(client, "org", "t", "user", conf);
    expect(out.validity_confirmation).toEqual(conf);
    expect(rpcCalls[0]).toEqual({ fn: "publish_liberacred_table", args: { p_org: "org", p_table: "t", p_user: "user", p_validity_confirmation: conf } });
  });
});

describe("recordUnmatchedConsorcioQuery", () => {
  it("chama a RPC com o texto recebido", async () => {
    const { client, rpcCalls } = fakeClient();
    await recordUnmatchedConsorcioQuery(client, "org", "bros 160");
    expect(rpcCalls).toEqual([{ fn: "record_consorcio_unmatched", args: { p_org: "org", p_text: "bros 160" } }]);
  });
});

describe("recordUnmatchedConsorcioQuery limite", () => {
  it("trunca o texto em 120 caracteres", async () => {
    const { client, rpcCalls } = fakeClient();
    await recordUnmatchedConsorcioQuery(client, "org", "a".repeat(300));
    expect((rpcCalls[0]!.args as any).p_text).toHaveLength(120);
  });
});

describe("listUnmatchedConsorcioQueries", () => {
  it("mapeia occurrences para count", async () => {
    const { client } = fakeClient({ consorcio_unmatched_queries: [{ data: [{ text: "x", occurrences: 3, last_seen_at: "t" }] }] });
    expect(await listUnmatchedConsorcioQueries(client, "org", 5)).toEqual([{ text: "x", count: 3, last_seen_at: "t" }]);
  });
});

describe("getPriceTableSettings cópia", () => {
  it("devolve cópia profunda dos padrões", async () => {
    const { client } = fakeClient({ price_table_settings: [{ data: null }] });
    const s = await getPriceTableSettings(client, "org");
    s.consorcio_prazos.Motocicletas!.push(99);
    expect(DEFAULT_PRICE_TABLE_SETTINGS.consorcio_prazos.Motocicletas).not.toContain(99);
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

describe("archiveLiberaCredTable", () => {
  it("arquiva só a publicada da organização (UPDATE com org, id e status published)", async () => {
    const { client, calls } = fakeClient({ liberacred_tables: [{ data: { id: "t" } }, { data: { id: "t", status: "archived", liberacred_rows: [] } }] });
    const out = await archiveLiberaCredTable(client, "org", "t");
    const upd = calls.filter((c) => c.table === "liberacred_tables");
    expect(upd.find((c) => c.op === "update")!.args[0]).toEqual({ status: "archived" });
    const eqs = upd.slice(0, upd.findIndex((c) => c.op === "select")).filter((c) => c.op === "eq").map((c) => c.args);
    expect(eqs).toEqual([["organization_id", "org"], ["id", "t"], ["status", "published"]]);
    expect(out!.status).toBe("archived");
  });
  it("nenhuma linha atualizada (outra org, inexistente ou não publicada) devolve null", async () => {
    const { client } = fakeClient({ liberacred_tables: [{ data: null }] });
    expect(await archiveLiberaCredTable(client, "org", "t")).toBeNull();
  });
  it("propaga erro do banco", async () => {
    const { client } = fakeClient({ liberacred_tables: [{ error: new Error("x") }] });
    await expect(archiveLiberaCredTable(client, "org", "t")).rejects.toThrow("x");
  });
});
