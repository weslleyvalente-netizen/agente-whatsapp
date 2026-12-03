import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ getPublishedLiberaCredTables: vi.fn(), getAdminClient: vi.fn(() => ({})) }));
vi.mock("@aula-agente/database", () => ({
  getPublishedLiberaCredTables: mocks.getPublishedLiberaCredTables,
  getAdminClient: mocks.getAdminClient,
}));

import { createConsultLiberaCredTool } from "./consult-liberacred.js";

const table = {
  id: "t1",
  programa: "Libera Cred",
  status: "published",
  vigente_em: "2026-09-23",
  conditions_text: "6x forma 50% entrada",
  published_at: "2026-09-24T00:00:00Z",
  rows: [
    { modelo: "FZ25 FAZER ABS", valor_base: 22382.7, entrada_pct: 40, valor_entrada: 8952.66, parcelas: { "12": 946.64, "18": 700.1 } },
    { modelo: "FACTOR 150 ED", valor_base: 15000, entrada_pct: 30, valor_entrada: 4500, parcelas: { "12": 700 } },
    { modelo: "MT-03", valor_base: 35000, entrada_pct: 30, valor_entrada: 10500, parcelas: { "12": 2000 } },
  ],
};
const exec = (input: object) => (createConsultLiberaCredTool({ organizationId: "org" }).execute as any)(input, {});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getPublishedLiberaCredTables.mockResolvedValue([table]);
});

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
});
