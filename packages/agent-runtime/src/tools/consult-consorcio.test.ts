import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { DEFAULT_PRICE_TABLE_SETTINGS, type ColetaCredito, type ConsorcioRule } from "@aula-agente/shared";

const mocks = vi.hoisted(() => ({
  listConsorcioRules: vi.fn(),
  getPriceTableSettings: vi.fn(),
  recordUnmatchedConsorcioQuery: vi.fn(),
  getAdminClient: vi.fn(() => ({ fake: "db" })),
  getColetaSnapshot: vi.fn(),
}));
vi.mock("@aula-agente/database", () => ({
  listConsorcioRules: mocks.listConsorcioRules,
  getPriceTableSettings: mocks.getPriceTableSettings,
  recordUnmatchedConsorcioQuery: mocks.recordUnmatchedConsorcioQuery,
  getAdminClient: mocks.getAdminClient,
}));
vi.mock("../price-tables/coleta-client.js", () => ({ getColetaSnapshot: mocks.getColetaSnapshot }));

import { resolveConsorcioQuote, createConsultConsorcioTool, sanitizeUnmatchedModelText } from "./consult-consorcio.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, "../../../shared/src/price-tables/__fixtures__/coleta-2026-12-02.json"), "utf8"));
const rows = fixture.creditos as ColetaCredito[];

const rule: ConsorcioRule = {
  id: "r1",
  label: "CG 160 Titan",
  aliases: ["titan 160"],
  site_bem: "FZ15 FAZER ABS",
  produto: "Motocicletas",
  observacao: "Equivalente da Titan",
  ativo: true,
};

const freshSnap = () => ({ coletadoEm: fixture.coletado_em, lastSuccessAt: new Date().toISOString(), rows });
const db = { fake: "db" } as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listConsorcioRules.mockResolvedValue([rule]);
  mocks.getPriceTableSettings.mockResolvedValue(structuredClone(DEFAULT_PRICE_TABLE_SETTINGS));
  mocks.recordUnmatchedConsorcioQuery.mockResolvedValue(undefined);
  mocks.getAdminClient.mockReturnValue({ fake: "db" });
  mocks.getColetaSnapshot.mockResolvedValue(freshSnap());
});

describe("resolveConsorcioQuote", () => {
  it("CG 160 Titan resolve para FZ15 FAZER ABS com 60x 530.73", async () => {
    const q: any = await resolveConsorcioQuote(db, "org", { modelo: "CG 160 Titan" }, { recordUnmatched: true, snapshot: freshSnap() });
    expect(q.status).toBe("ok");
    expect(q.bem).toBe("FZ15 FAZER ABS");
    expect(q.itens.find((i: any) => i.prazo === 60).parcela).toBe(530.73);
    expect(q.observacao).toBe("Equivalente da Titan");
    expect(q.coleta).toMatch(/^coleta de \d\d\/\d\d às \d\d:\d\d$/);
  });

  it("modelo desconhecido: sem_regra e grava o texto normalizado", async () => {
    const q = await resolveConsorcioQuote(db, "org", { modelo: "Bros 160" }, { recordUnmatched: true, snapshot: freshSnap() });
    expect(q.status).toBe("sem_regra");
    expect(mocks.recordUnmatchedConsorcioQuery).toHaveBeenCalledWith(db, "org", "bros 160");
  });

  it("no sandbox não grava", async () => {
    const q = await resolveConsorcioQuote(db, "org", { modelo: "Bros 160" }, { recordUnmatched: false, snapshot: freshSnap() });
    expect(q.status).toBe("sem_regra");
    expect(mocks.recordUnmatchedConsorcioQuery).not.toHaveBeenCalled();
  });

  it("coleta com lastSuccessAt de 40 h atrás: indisponivel", async () => {
    const old = { ...freshSnap(), lastSuccessAt: new Date(Date.now() - 40 * 3_600_000).toISOString() };
    const q: any = await resolveConsorcioQuote(db, "org", { modelo: "CG 160 Titan" }, { recordUnmatched: true, snapshot: old });
    expect(q.status).toBe("indisponivel");
    expect(q.coleta).toBeDefined();
  });

  it("snapshot nulo: indisponivel sem coleta", async () => {
    const q: any = await resolveConsorcioQuote(db, "org", { modelo: "CG 160 Titan" }, { recordUnmatched: true, snapshot: null });
    expect(q).toEqual({ status: "indisponivel" });
  });

  it("falha ao gravar consulta sem regra não muda a resposta", async () => {
    mocks.recordUnmatchedConsorcioQuery.mockRejectedValue(new Error("rpc down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const q = await resolveConsorcioQuote(db, "org", { modelo: "Bros 160" }, { recordUnmatched: true, snapshot: freshSnap() });
    expect(q.status).toBe("sem_regra");
    expect(spy.mock.calls.flat().join(" ")).not.toContain("bros");
    spy.mockRestore();
  });

  it("prazo específico vira o único alvo (FZ15, 72 -> 75x 444.2)", async () => {
    const q: any = await resolveConsorcioQuote(db, "org", { modelo: "CG 160 Titan", prazo: 72 }, { recordUnmatched: true, snapshot: freshSnap() });
    expect(q.itens).toMatchObject([{ prazo: 75, parcela: 444.2 }]);
    expect(q.itens).toHaveLength(1);
    expect(q.prazo_solicitado_disponivel).toBe(true);
  });

  it("prazo pedido sem prazo próximo: usa o disponível mais próximo e marca prazo_solicitado_disponivel false", async () => {
    const q: any = await resolveConsorcioQuote(db, "org", { modelo: "CG 160 Titan", prazo: 200 }, { recordUnmatched: true, snapshot: freshSnap() });
    const maior = Math.max(...rows.filter((r) => r.bem === "FZ15 FAZER ABS" && r.vagas > 0).map((r) => r.prazo_contratado));
    expect(q.status).toBe("ok");
    expect(q.itens.map((i: any) => i.prazo)).toEqual([maior]);
    expect(q.prazo_solicitado_disponivel).toBe(false);
  });

  it("modelo sem regra com telefone: grava só o texto do modelo, sem a sequência de dígitos", async () => {
    await resolveConsorcioQuote(db, "org", { modelo: "xmax 300 11 98765-4321" }, { recordUnmatched: true, snapshot: freshSnap() });
    expect(mocks.recordUnmatchedConsorcioQuery).toHaveBeenCalledWith(db, "org", "xmax 300");
  });

  it("credito_desejado 38000 sem modelo: ok_multi com 3 opções, a primeira só reduzida", async () => {
    const q: any = await resolveConsorcioQuote(db, "org", { credito_desejado: 38000 }, { recordUnmatched: true, snapshot: freshSnap() });
    expect(q.status).toBe("ok_multi");
    expect(q.opcoes).toHaveLength(3);
    expect(q.opcoes[0].itens).toEqual([]);
    expect(q.opcoes[0].parcela_reduzida_ate_contemplacao.itens[0].credito_cheio).toBe(38000);
  });

  it("credito_desejado com uma opção de cota reduzida sem crédito confirmado: bloqueia a cotação inteira", async () => {
    const semEfetivo = rows.map((r) => (r.bem === "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)" ? { ...r, valor_credito_efetivo: null } : r));
    const snap = { ...freshSnap(), rows: semEfetivo };
    const q: any = await resolveConsorcioQuote(db, "org", { credito_desejado: 38000 }, { recordUnmatched: true, snapshot: snap });
    expect(q).toEqual({ status: "requer_consultor", motivo: "cota_reduzida_sem_credito_confirmado", coleta: expect.any(String) });
  });
});

describe("sanitizeUnmatchedModelText", () => {
  it("remove sequências de 5+ dígitos (com separadores) e mantém o número do modelo", () => {
    expect(sanitizeUnmatchedModelText("xmax 300 11 98765-4321")).toBe("xmax 300");
    expect(sanitizeUnmatchedModelText("Bros 160 (11) 98765.4321")).toBe("bros 160");
    expect(sanitizeUnmatchedModelText("fan 9876 5432")).toBe("fan");
    expect(sanitizeUnmatchedModelText("cpf 123.456.789-00 biz")).toBe("cpf biz");
    expect(sanitizeUnmatchedModelText("11 98765 4321")).toBe("");
    expect(sanitizeUnmatchedModelText("Biz 125")).toBe("biz 125");
    expect(sanitizeUnmatchedModelText("MT-03")).toBe("mt 03");
    expect(sanitizeUnmatchedModelText("nmax tel11987654321")).toBe("nmax tel");
  });

  it("texto que vira vazio depois da limpeza não é gravado", async () => {
    await resolveConsorcioQuote(db, "org", { modelo: "11 98765-4321" }, { recordUnmatched: true, snapshot: freshSnap() });
    expect(mocks.recordUnmatchedConsorcioQuery).not.toHaveBeenCalled();
  });
});

describe("consultarConsorcio tool", () => {
  const exec = (input: object, sandbox = false) =>
    (createConsultConsorcioTool({ organizationId: "org", sandbox }).execute as any)(input, {});

  it("devolve valores formatados em R$", async () => {
    const r = await exec({ modelo: "CG 160 Titan" });
    expect(r.status).toBe("ok");
    const i60 = r.itens.find((i: any) => i.prazo === 60);
    expect(i60.parcela_fmt).toBe("R$ 530,73");
    expect(i60.valor_credito_fmt).toMatch(/^R\$ [\d.]+,\d\d$/);
    expect(r.menor_parcela.parcela_fmt).toMatch(/^R\$ /);
  });

  it("cota reduzida: menor_parcela null, bloco reduzido formatado com aviso", async () => {
    const r = await exec({ credito_desejado: 38000 });
    expect(r.status).toBe("ok_multi");
    const red = r.opcoes[0];
    expect(red.menor_parcela).toBeNull();
    expect(red.parcela_reduzida_ate_contemplacao.aviso).toContain("R$ 26.600,00");
    expect(red.parcela_reduzida_ate_contemplacao.itens[0].credito_ate_contemplacao_fmt).toBe("R$ 26.600,00");
    expect(red.parcela_reduzida_ate_contemplacao.itens[0].credito_cheio_fmt).toBe("R$ 38.000,00");
    expect(red.parcela_reduzida_ate_contemplacao.itens[0].percentual_ate_contemplacao_fmt).toBe("70%");
    expect(red.parcela_reduzida_ate_contemplacao.aviso).toContain("que corresponde a 70% do crédito cheio de R$ 38.000,00");
  });

  it("cota reduzida: sem campo genérico de crédito, só credito_ate_contemplacao e credito_cheio com nome explícito", async () => {
    const r = await exec({ credito_desejado: 38000 });
    for (const i of r.opcoes[0].parcela_reduzida_ate_contemplacao.itens) {
      expect(i).not.toHaveProperty("valor_credito");
      expect(i).not.toHaveProperty("valor_credito_fmt");
      expect(i.credito_ate_contemplacao).toBeLessThan(i.credito_cheio);
      expect(i.parcela_fmt).toMatch(/^R\$ /);
    }
    expect(JSON.stringify(r.opcoes[0].parcela_reduzida_ate_contemplacao.itens)).not.toContain('"valor_credito');
  });

  it("descrição manda dizer crédito até a contemplação e cheio juntos, e nunca o cheio como disponível", () => {
    const d = createConsultConsorcioTool({ organizationId: "org" }).description!;
    expect(d).toContain("credito_ate_contemplacao_fmt");
    expect(d).toContain("Nunca apresente o crédito cheio como disponível antes da contemplação");
    expect(d).toContain("modelos_possiveis");
    expect(d).toContain("Se o status for `requer_consultor`, NÃO informe nenhum valor");
  });

  it("descrição: percentual é a parte do crédito até a contemplação (nunca desconto) e nunca inventa a parcela depois", () => {
    const d = createConsultConsorcioTool({ organizationId: "org" }).description!;
    expect(d).toContain("percentual_ate_contemplacao_fmt");
    expect(d).toContain("nunca o apresente como desconto");
    expect(d).toContain("Isso não é plano de crédito parcial nem 110% TOP");
    expect(d).toContain("Nunca calcule, estime nem informe a parcela depois da contemplação");
    expect(d).toContain("comercial, natural e objetiva");
  });

  it("modelo com cota reduzida sem crédito confirmado: sai sem nenhum valor", async () => {
    mocks.listConsorcioRules.mockResolvedValue([{ ...rule, label: "Carro 38", aliases: [], site_bem: "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)", produto: "Automóveis" }]);
    mocks.getColetaSnapshot.mockResolvedValue({ ...freshSnap(), rows: rows.map((r) => ({ ...r, valor_credito_efetivo: null })) });
    const r = await exec({ modelo: "Carro 38" });
    expect(r).toEqual({ status: "requer_consultor", motivo: "cota_reduzida_sem_credito_confirmado", coleta: expect.any(String) });
    expect(JSON.stringify(r)).not.toMatch(/"parcela|"valor_credito|"credito_ate|"credito_cheio|"itens|R\$/);
  });

  it("modelo ambíguo: sem valores, devolve modelos_possiveis e não grava como sem regra", async () => {
    const mk = (id: string, label: string, aliases: string[], site_bem: string): ConsorcioRule =>
      ({ id, label, aliases, site_bem, produto: "Motocicletas", observacao: null, ativo: true });
    mocks.listConsorcioRules.mockResolvedValue([
      mk("ed", "Factor 150 ED", ["factor 150", "factor"], "FACTOR 150 ED - 110% TOP"),
      // O fixture de 02/12 não tem a DX: aponta para outro bem só para provar que o nome completo escolhe a regra certa.
      mk("dx", "Factor 150 DX", ["factor 150 dx"], "FZ15 FAZER ABS - 110% TOP"),
    ]);
    const r = await exec({ modelo: "Factor 150" });
    expect(r).toEqual({ status: "ambiguo", coleta: expect.stringMatching(/^coleta de /), modelos_possiveis: ["Factor 150 DX", "Factor 150 ED"] });
    expect(mocks.recordUnmatchedConsorcioQuery).not.toHaveBeenCalled();
    const dx = await exec({ modelo: "Factor 150 DX" });
    expect(dx.status).toBe("ok");
    expect(dx.bem).toBe("FZ15 FAZER ABS - 110% TOP");
  });

  it("sandbox não grava consulta sem regra", async () => {
    await exec({ modelo: "Bros 160" }, true);
    expect(mocks.recordUnmatchedConsorcioQuery).not.toHaveBeenCalled();
    await exec({ modelo: "Bros 160" }, false);
    expect(mocks.recordUnmatchedConsorcioQuery).toHaveBeenCalledTimes(1);
  });

  it("nunca lança: erro de banco vira indisponivel", async () => {
    mocks.listConsorcioRules.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await exec({ modelo: "CG 160 Titan" });
    expect(r).toEqual({ status: "indisponivel" });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
