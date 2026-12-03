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
    expect(r.programas[0].linhas).toHaveLength(2);
  });

  it("NMAX fora da tabela: modelo_fora_do_programa", async () => {
    expect(await exec({ modelo: "NMAX" })).toEqual({ status: "modelo_fora_do_programa" });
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
