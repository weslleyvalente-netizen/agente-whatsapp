import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getPublishedLiberaCredTables: vi.fn(),
  getAdminClient: vi.fn(() => ({})),
  getOrganizationById: vi.fn(),
}));
vi.mock("@aula-agente/database", () => ({
  getPublishedLiberaCredTables: mocks.getPublishedLiberaCredTables,
  getAdminClient: mocks.getAdminClient,
  getOrganizationById: mocks.getOrganizationById,
}));

import { createConsultLiberaCredTool, matchLiberaCredModelos } from "./consult-liberacred.js";

const table = {
  id: "t1",
  programa: "Libera Cred",
  status: "published",
  vigente_em: "2026-09-23",
  conditions_text: "6x forma 50% entrada",
  published_at: "2026-09-24T00:00:00Z",
  // Enviada ao CRM em 23/09 (12:00 BRT): a validade conta daqui.
  created_at: "2026-09-23T15:00:00Z",
  rows: [
    { modelo: "FZ25 FAZER ABS", valor_base: 22382.7, entrada_pct: 40, valor_entrada: 8952.66, parcelas: { "12": 946.64, "18": 700.1 } },
    { modelo: "FACTOR 150 ED", valor_base: 15000, entrada_pct: 30, valor_entrada: 4500, parcelas: { "12": 700 } },
    { modelo: "MT-03", valor_base: 35000, entrada_pct: 30, valor_entrada: 10500, parcelas: { "12": 2000 } },
  ],
};
const exec = (input: object) => (createConsultLiberaCredTool({ organizationId: "org" }).execute as any)(input, {});

beforeEach(() => {
  vi.clearAllMocks();
  // 10/10/2026 12:00 BRT: a tabela de 23/09/2026 está dentro do limite padrão de 30 dias.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-10T15:00:00Z"));
  mocks.getPublishedLiberaCredTables.mockResolvedValue([table]);
  mocks.getOrganizationById.mockResolvedValue({ settings: {} });
});
afterEach(() => vi.useRealTimers());

describe("consultarLiberaCred", () => {
  it("fz25 acha FZ25 FAZER ABS, com valores formatados", async () => {
    const r = await exec({ modelo: "fz25" });
    expect(r.status).toBe("ok");
    expect(r.programas[0].tabela).toBe("tabela de 23/09/2026");
    expect(r.programas[0].condicoes).toBe("6x forma 50% entrada");
    expect(r.programas[0].linhas).toHaveLength(1);
    const l = r.programas[0].linhas[0];
    expect(l.modelo).toBe("FZ25 FAZER ABS");
    expect(l.valor_entrada).toBe(8952.66);
    expect(l.valor_entrada_fmt).toBe("R$ 8.952,66");
    expect(l.parcelas_fmt["12"]).toBe("R$ 946,64");
  });

  it("modelo mais específico que a linha também casa (tokens da linha dentro da consulta)", async () => {
    const r = await exec({ modelo: "Yamaha Factor 150 ED 2026" });
    expect(r.programas[0].linhas.map((l: any) => l.modelo)).toEqual(["FACTOR 150 ED"]);
  });

  it("sem modelo devolve todas as linhas", async () => {
    const r = await exec({});
    expect(r.programas[0].linhas).toHaveLength(3);
  });

  it("mt03, mt 03 e MT-03 casam a linha MT-03", async () => {
    for (const m of ["mt03", "mt 03", "MT-03", "Yamaha MT03 ABS"]) {
      const r = await exec({ modelo: m });
      expect(r.status).toBe("ok");
      expect(r.programas[0].linhas.map((l: any) => l.modelo)).toEqual(["MT-03"]);
    }
  });

  it("fz 25 junta letra e número e casa FZ25 FAZER ABS", async () => {
    const r = await exec({ modelo: "fz 25" });
    expect(r.programas[0].linhas.map((l: any) => l.modelo)).toEqual(["FZ25 FAZER ABS"]);
  });

  it("'fazer 250' não casa em silêncio com outro modelo: devolve a lista", async () => {
    const r = await exec({ modelo: "fazer 250" });
    expect(r).toEqual({
      status: "modelo_nao_encontrado",
      modelos_disponiveis: ["FZ25 FAZER ABS", "FACTOR 150 ED", "MT-03"],
    });
  });

  it("modelo desconhecido: modelo_nao_encontrado com os modelos da tabela publicada (nunca 'fora do programa')", async () => {
    const r = await exec({ modelo: "NMAX" });
    expect(r.status).toBe("modelo_nao_encontrado");
    expect(r.modelos_disponiveis).toEqual(["FZ25 FAZER ABS", "FACTOR 150 ED", "MT-03"]);
    expect(JSON.stringify(r)).not.toContain("fora_do_programa");
  });

  it("descrição orienta a conferir modelos_disponiveis e não fala em 'fora do programa'", () => {
    const d = createConsultLiberaCredTool({ organizationId: "org" }).description!;
    expect(d).toContain("modelos_disponiveis");
    expect(d).not.toContain("modelo_fora_do_programa");
  });

  it("sem tabela publicada: indisponivel", async () => {
    mocks.getPublishedLiberaCredTables.mockResolvedValue([]);
    expect(await exec({ modelo: "fz25" })).toEqual({ status: "indisponivel" });
  });

  it("erro de banco: indisponivel, sem lançar", async () => {
    mocks.getPublishedLiberaCredTables.mockRejectedValue(new Error("x"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await exec({})).toEqual({ status: "indisponivel" });
    spy.mockRestore();
  });

  it("modelo ambíguo: não devolve valores, pede confirmação com modelos_possiveis", async () => {
    mocks.getPublishedLiberaCredTables.mockResolvedValue([
      { ...table, rows: [...table.rows, { modelo: "FACTOR 150 DX", valor_base: 15500, entrada_pct: 30, valor_entrada: 4650, parcelas: { "12": 720 } }] },
    ]);
    const r = await exec({ modelo: "Factor 150" });
    expect(r).toEqual({ status: "ambiguo", modelos_possiveis: ["FACTOR 150 ED", "FACTOR 150 DX"] });
    expect(JSON.stringify(r)).not.toContain("700");
    const dx = await exec({ modelo: "Factor 150 DX" });
    expect(dx.programas[0].linhas.map((l: any) => l.modelo)).toEqual(["FACTOR 150 DX"]);
    const ed = await exec({ modelo: "factor 150 ed" });
    expect(ed.programas[0].linhas.map((l: any) => l.modelo)).toEqual(["FACTOR 150 ED"]);
  });

  it("descrição manda confirmar com o cliente no status ambiguo", () => {
    const d = createConsultLiberaCredTool({ organizationId: "org" }).description!;
    expect(d).toContain("ambiguo");
    expect(d).toContain("modelos_possiveis");
  });

  it("validade conta do envio: enviada em 23/09 e publicada só em 03/12 está vencida em 03/12 (publicar não renova)", async () => {
    vi.setSystemTime(new Date("2026-12-03T15:00:00Z"));
    mocks.getPublishedLiberaCredTables.mockResolvedValue([{ ...table, published_at: "2026-12-03T12:00:00Z" }]);
    expect(await exec({ modelo: "fz25" })).toEqual({ status: "indisponivel", motivo: "tabela_vencida" });
    expect(await exec({})).toEqual({ status: "indisponivel", motivo: "tabela_vencida" });
  });

  it("tabela com vigência de 23/09 enviada em 03/12: cota até 02/01 e vence em 03/01", async () => {
    mocks.getPublishedLiberaCredTables.mockResolvedValue([{ ...table, created_at: "2026-12-03T14:00:00Z", published_at: "2026-12-03T14:30:00Z" }]);
    vi.setSystemTime(new Date("2026-12-03T15:00:00Z"));
    expect((await exec({ modelo: "fz25" })).status).toBe("ok");
    vi.setSystemTime(new Date("2027-01-02T20:00:00Z"));
    expect((await exec({ modelo: "fz25" })).status).toBe("ok");
    vi.setSystemTime(new Date("2027-01-03T15:00:00Z"));
    expect(await exec({ modelo: "fz25" })).toEqual({ status: "indisponivel", motivo: "tabela_vencida" });
  });

  it("usa o limite configurado na organização (libera_cred_table_max_age_days)", async () => {
    vi.setSystemTime(new Date("2026-12-03T15:00:00Z"));
    mocks.getOrganizationById.mockResolvedValue({ settings: { libera_cred_table_max_age_days: 90 } });
    expect((await exec({ modelo: "fz25" })).status).toBe("ok");
    mocks.getOrganizationById.mockResolvedValue({ settings: { libera_cred_table_max_age_days: 60 } });
    expect((await exec({ modelo: "fz25" })).status).toBe("indisponivel");
  });

  it("sem vigência: indisponivel (vencida)", async () => {
    mocks.getPublishedLiberaCredTables.mockResolvedValue([{ ...table, vigente_em: null }]);
    expect(await exec({ modelo: "fz25" })).toEqual({ status: "indisponivel", motivo: "tabela_vencida" });
  });

  it("modelo que só existe em programa vencido: indisponivel, nunca cota pela tabela vencida", async () => {
    const velha = { ...table, id: "t0", programa: "Antigo", vigente_em: "2026-01-08", created_at: "2026-01-08T12:00:00Z",
      rows: [{ modelo: "NMAX", valor_base: 20000, entrada_pct: 30, valor_entrada: 6000, parcelas: { "12": 900 } }] };
    mocks.getPublishedLiberaCredTables.mockResolvedValue([table, velha]);
    expect(await exec({ modelo: "nmax" })).toEqual({ status: "indisponivel", motivo: "tabela_vencida" });
    const all = await exec({});
    expect(all.programas.map((p: any) => p.programa)).toEqual(["Libera Cred"]);
  });

  it("falha ao ler o limite: usa o padrão de 30 dias, sem lançar", async () => {
    mocks.getOrganizationById.mockRejectedValue(new Error("x"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await exec({ modelo: "fz25" })).status).toBe("ok");
    spy.mockRestore();
  });
});

describe("matchLiberaCredModelos", () => {
  const modelos = ["Factor 150", "Factor 150 DX", "FZ15", "FZ25", "Crosser S", "Crosser Z", "MT-03"];
  it("únicos", () => {
    expect(matchLiberaCredModelos(modelos, "fz25")).toEqual(["FZ25"]);
    expect(matchLiberaCredModelos(modelos, "factor 150 dx")).toEqual(["Factor 150 DX"]);
    expect(matchLiberaCredModelos(modelos, "Factor 150 ED")).toEqual(["Factor 150"]);
    expect(matchLiberaCredModelos(modelos, "mt 03")).toEqual(["MT-03"]);
  });
  it("ambíguos", () => {
    expect(matchLiberaCredModelos(modelos, "Factor 150")).toEqual(["Factor 150", "Factor 150 DX"]);
    expect(matchLiberaCredModelos(modelos, "crosser")).toEqual(["Crosser S", "Crosser Z"]);
  });
  it("nenhum", () => expect(matchLiberaCredModelos(modelos, "fazer 250")).toEqual([]));
  it("número de modelo que a linha não tem não casa; ano não conta", () => {
    const m = ["Lander", "FZ25", "MT-03", "Factor 150"];
    expect(matchLiberaCredModelos(m, "Lander 300")).toEqual([]);
    expect(matchLiberaCredModelos(m, "MT-09")).toEqual([]);
    expect(matchLiberaCredModelos(m, "Factor 125")).toEqual([]);
    expect(matchLiberaCredModelos(m, "Lander 2025")).toEqual(["Lander"]);
    expect(matchLiberaCredModelos(m, "fz 25")).toEqual(["FZ25"]);
    expect(matchLiberaCredModelos(m, "mt 03")).toEqual(["MT-03"]);
  });
});
