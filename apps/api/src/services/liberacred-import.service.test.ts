import { describe, it, expect, vi, beforeEach } from "vitest";

const st = vi.hoisted(() => ({
  agents: [] as any[],
  published: [] as any[],
  record: vi.fn(async () => {}),
  createModel: vi.fn(() => "MODEL"),
  resolveApiKey: vi.fn(async () => "KEY"),
}));
vi.mock("@aula-agente/database", () => ({
  getAdminClient: () => ({}),
  getAgentsByOrganization: async () => st.agents,
  getPublishedLiberaCredTables: async () => st.published,
  getPriceTableSettings: async () => ({ liberacred_change_alert_pct: 15 }),
  recordAiUsageEvent: (...a: any[]) => (st.record as any)(...a),
}));
vi.mock("@aula-agente/agent-runtime", () => ({
  createModel: (...a: any[]) => (st.createModel as any)(...a),
  resolveApiKey: (...a: any[]) => (st.resolveApiKey as any)(...a),
  extractTokenUsage: () => ({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }),
}));
import { extractLiberaCredFromPdf } from "./liberacred-import.service.js";

const rows = (entradaFz25 = 8952.66) => [
  { modelo: "FZ25 FAZER ABS", valor_base: 29842.2, entrada_pct: 30, valor_entrada: entradaFz25, parcelas: { "12": 946.64, "18": 637.23 } },
  { modelo: "FZ15 FAZER ABS CONNECTED", valor_base: 25358.2, entrada_pct: 30, valor_entrada: 7607.46, parcelas: { "12": 808.25, "18": 544.96 } },
];
const extraction = (r = rows()) => ({ programa: "Libera Cred 12x/18x", vigente_em: "2026-01-08", conditions_text: "regras", rows: r });
const pdf = Buffer.from("%PDF-1.4 x");

beforeEach(() => {
  st.agents = [
    { id: "a2", provider: "anthropic", model: "m2", is_active: true, created_at: "2026-02-01" },
    { id: "a1", provider: "anthropic", model: "m1", is_active: true, created_at: "2026-01-01" },
    { id: "a0", provider: "openai", model: "g", is_active: true, created_at: "2025-01-01" },
  ];
  st.published = [];
  st.record.mockClear();
});

describe("extractLiberaCredFromPdf", () => {
  it("devolve a extração sem flags e envia o PDF como arquivo", async () => {
    const generate = vi.fn(async () => ({ object: extraction(), usage: {} })) as any;
    const r = await extractLiberaCredFromPdf({ pdf, organizationId: "o", generate });
    expect(r.extraction.rows).toHaveLength(2);
    expect(r.flags).toEqual([]);
    const arg = generate.mock.calls[0][0];
    expect(arg.messages[0].content[1]).toMatchObject({ type: "file", mediaType: "application/pdf", data: pdf });
    expect(st.createModel).toHaveBeenCalledWith("anthropic", "m1", "KEY");
  });
  it("sinaliza entrada errada", async () => {
    const generate = vi.fn(async () => ({ object: extraction(rows(9999)), usage: {} })) as any;
    const r = await extractLiberaCredFromPdf({ pdf, organizationId: "o", generate });
    expect(r.flags.map((f) => f.id)).toContain("entrada:FZ25 FAZER ABS:30");
  });
  it("registra o custo com liberacred_import e o agente escolhido", async () => {
    const generate = vi.fn(async () => ({ object: extraction(), usage: {} })) as any;
    await extractLiberaCredFromPdf({ pdf, organizationId: "o", generate });
    expect(st.record).toHaveBeenCalledWith({}, expect.objectContaining({ source: "liberacred_import", agentId: "a1", organizationId: "o", model: "m1", inputTokens: 10 }));
  });
  it("compara com a publicada do mesmo programa", async () => {
    st.published = [{ programa: "Libera Cred 12x/18x", status: "published", vigente_em: "2025-06-01", rows: [{ ...rows()[0], parcelas: { "12": 500, "18": 637.23 } }] }];
    const generate = vi.fn(async () => ({ object: extraction(), usage: {} })) as any;
    const r = await extractLiberaCredFromPdf({ pdf, organizationId: "o", generate });
    expect(r.flags.map((f) => f.id)).toContain("variacao:FZ25 FAZER ABS:30:12");
  });
  it("sem agente Anthropic ativo lança erro explícito", async () => {
    st.agents = [{ id: "a0", provider: "openai", model: "g", is_active: true, created_at: "x" }];
    await expect(extractLiberaCredFromPdf({ pdf, organizationId: "o", generate: vi.fn() as any })).rejects.toThrow("Nenhum agente Anthropic ativo para ler o PDF");
  });
  it("normaliza a vigência", async () => {
    const run = async (v: string | null) => (await extractLiberaCredFromPdf({ pdf, organizationId: "o", generate: vi.fn(async () => ({ object: { ...extraction(), vigente_em: v }, usage: {} })) as any }));
    expect((await run("08/01/2026")).extraction.vigente_em).toBe("2026-01-08");
    expect((await run("2026-02-30")).extraction.vigente_em).toBeNull();
    const r = await run("8 de janeiro de 2026");
    expect(r.extraction.vigente_em).toBeNull();
    expect(r.flags.map((f) => f.id)).toContain("sem-vigencia");
  });
  it("com uma única tabela publicada, programa da IA com 'Libera Cred' usa o nome da publicada", async () => {
    st.published = [{ programa: "Libera Cred Yamaha 0 km", status: "published", vigente_em: "2025-06-01", rows: [{ ...rows()[0], parcelas: { "12": 500, "18": 637.23 } }] }];
    const generate = vi.fn(async () => ({ object: { ...extraction(), programa: "LIBERA CRED 12x e 18x" }, usage: {} })) as any;
    const r = await extractLiberaCredFromPdf({ pdf, organizationId: "o", generate });
    expect(r.extraction.programa).toBe("Libera Cred Yamaha 0 km");
    // Com o mesmo programa, as conferências comparam com a publicada.
    expect(r.flags.map((f) => f.id)).toContain("variacao:FZ25 FAZER ABS:30:12");
  });
  it("não troca o programa com duas publicadas ou quando a IA não fala em Libera Cred", async () => {
    st.published = [
      { programa: "Libera Cred A", status: "published", vigente_em: "2025-06-01", rows: [] },
      { programa: "Libera Cred B", status: "published", vigente_em: "2025-06-01", rows: [] },
    ];
    const run = async (programa: string) =>
      (await extractLiberaCredFromPdf({ pdf, organizationId: "o", generate: vi.fn(async () => ({ object: { ...extraction(), programa }, usage: {} })) as any })).extraction.programa;
    expect(await run("Libera Cred 12x/18x")).toBe("Libera Cred 12x/18x");
    st.published = [{ programa: "Libera Cred A", status: "published", vigente_em: "2025-06-01", rows: [] }];
    expect(await run("Plano Moto Fácil")).toBe("Plano Moto Fácil");
  });
  it("programa vazio vira Libera Cred", async () => {
    const r = await extractLiberaCredFromPdf({ pdf, organizationId: "o", generate: vi.fn(async () => ({ object: { ...extraction(), programa: "  " }, usage: {} })) as any });
    expect(r.extraction.programa).toBe("Libera Cred");
  });
  it("registra o custo quando a geração falha com usage e repassa o erro; usa timeout", async () => {
    const generate = vi.fn(async () => { throw Object.assign(new Error("no object"), { usage: { inputTokens: 1 } }); }) as any;
    await expect(extractLiberaCredFromPdf({ pdf, organizationId: "o", generate })).rejects.toThrow("no object");
    expect(st.record).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0].abortSignal).toBeInstanceOf(AbortSignal);
  });
});
