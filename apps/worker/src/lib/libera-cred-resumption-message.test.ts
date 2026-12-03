import { describe, it, expect, vi, afterEach } from "vitest";

const { generateObject, createModel, getPublishedLiberaCredTables } = vi.hoisted(() => ({
  generateObject: vi.fn(),
  createModel: vi.fn(),
  getPublishedLiberaCredTables: vi.fn(),
}));

vi.mock("ai", () => ({ generateObject }));
vi.mock("@aula-agente/agent-runtime", () => ({ createModel }));
vi.mock("@aula-agente/database", () => ({
  getAdminClient: () => ({}),
  getPublishedLiberaCredTables,
}));

import { buildOutdatedWarning, generateLiberaCredResumptionSuggestion } from "./libera-cred-resumption-message.js";

const baseParams = {
  organizationId: "org-1",
  agentId: "agent-1",
  provider: "anthropic" as const,
  model: "claude-sonnet-5",
  apiKey: "chat-key",
  tableMaxAgeDays: 60,
  todayISODate: "2026-12-03",
};

function table(overrides: Record<string, unknown> = {}) {
  return {
    id: "t-1",
    programa: "moto",
    status: "published",
    vigente_em: "2026-11-20",
    conditions_text: "Entrada mínima conforme modelo.",
    source_pdf_path: null,
    extraction_flags: [],
    acknowledged_flags: [],
    published_at: "2026-11-21T10:00:00Z",
    created_at: "2026-11-21T09:00:00Z",
    rows: [
      {
        modelo: "FZ25 FAZER ABS",
        valor_base: 22000,
        entrada_pct: 20,
        valor_entrada: 4400,
        parcelas: { "12": 1800.5, "18": 1300 },
      },
    ],
    ...overrides,
  };
}

const okObject = {
  object: { message: "Oi! Posso retomar sua proposta?", table_date_found_in_text: null, table_found: true },
};

afterEach(() => {
  vi.resetAllMocks();
});

describe("generateLiberaCredResumptionSuggestion", () => {
  it("falls back to the outdated warning when there is no published table", async () => {
    getPublishedLiberaCredTables.mockResolvedValue([]);

    const result = await generateLiberaCredResumptionSuggestion(baseParams);

    expect(result).toEqual({ description: buildOutdatedWarning(), outdated: true });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("uses the published table: prompt has the rows and date, result ends with the table date", async () => {
    getPublishedLiberaCredTables.mockResolvedValue([table()]);
    createModel.mockReturnValue("mock-model");
    generateObject.mockResolvedValue(okObject);

    const result = await generateLiberaCredResumptionSuggestion(baseParams);

    const prompt = generateObject.mock.calls[0][0].prompt as string;
    expect(prompt).toContain("FZ25 FAZER ABS");
    expect(prompt).toContain("tabela de 20/11/2026");
    expect(prompt).toContain("R$ 4.400,00");
    expect(prompt).toContain("12x R$ 1.800,50");
    expect(prompt).toContain("Entrada mínima conforme modelo.");
    expect(result.outdated).toBe(false);
    expect(result.description.endsWith(" (tabela vigente em 20/11/2026)")).toBe(true);
    expect(result.description).toContain("Oi! Posso retomar sua proposta?");
  });

  it("is outdated when vigente_em is older than the age cap", async () => {
    getPublishedLiberaCredTables.mockResolvedValue([table({ vigente_em: "2026-09-01" })]);

    const result = await generateLiberaCredResumptionSuggestion(baseParams);

    expect(result).toEqual({ description: buildOutdatedWarning(), outdated: true });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("is outdated when the published table has no vigente_em", async () => {
    getPublishedLiberaCredTables.mockResolvedValue([table({ vigente_em: null })]);

    const result = await generateLiberaCredResumptionSuggestion(baseParams);

    expect(result.outdated).toBe(true);
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("is outdated when any one of several tables is outdated; includes all when all fresh", async () => {
    getPublishedLiberaCredTables.mockResolvedValue([
      table(),
      table({ id: "t-2", programa: "auto", vigente_em: "2026-01-01" }),
    ]);
    expect((await generateLiberaCredResumptionSuggestion(baseParams)).outdated).toBe(true);

    getPublishedLiberaCredTables.mockResolvedValue([
      table(),
      table({
        id: "t-2",
        programa: "auto",
        vigente_em: "2026-11-25",
        rows: [{ modelo: "CIVIC TOURING", valor_base: null, entrada_pct: null, valor_entrada: null, parcelas: {} }],
      }),
    ]);
    createModel.mockReturnValue("mock-model");
    generateObject.mockResolvedValue(okObject);

    const result = await generateLiberaCredResumptionSuggestion(baseParams);

    const prompt = generateObject.mock.calls[0][0].prompt as string;
    expect(prompt).toContain("FZ25 FAZER ABS");
    expect(prompt).toContain("CIVIC TOURING");
    expect(result.description.endsWith(" (tabela vigente em 25/11/2026)")).toBe(true);
  });

  it("falls back to the warning when the model says the table wasn't found or gives no message", async () => {
    getPublishedLiberaCredTables.mockResolvedValue([table()]);
    createModel.mockReturnValue("mock-model");
    generateObject.mockResolvedValue({ object: { message: null, table_date_found_in_text: null, table_found: false } });

    const result = await generateLiberaCredResumptionSuggestion(baseParams);

    expect(result).toEqual({ description: buildOutdatedWarning(), outdated: true });
  });

  it("falls back to the warning when generation throws", async () => {
    getPublishedLiberaCredTables.mockResolvedValue([table()]);
    createModel.mockReturnValue("mock-model");
    generateObject.mockRejectedValue(new Error("model timeout"));

    const result = await generateLiberaCredResumptionSuggestion(baseParams);

    expect(result).toEqual({ description: buildOutdatedWarning(), outdated: true });
  });

  it("falls back to the warning when reading the tables throws", async () => {
    getPublishedLiberaCredTables.mockRejectedValue(new Error("db down"));

    const result = await generateLiberaCredResumptionSuggestion(baseParams);

    expect(result).toEqual({ description: buildOutdatedWarning(), outdated: true });
    expect(generateObject).not.toHaveBeenCalled();
  });
});
