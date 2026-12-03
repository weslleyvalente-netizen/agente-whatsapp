import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  buildConsorcioQuote,
  DEFAULT_REDUCED_QUOTA_NOTICE,
  formatBRL,
  formatColetaLabel,
  isColetaStale,
  matchConsorcioRule,
  normalizeModelText,
  renderReducedNotice,
  selectBensByCredit,
  type ColetaCredito,
} from "./consorcio.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, "__fixtures__", "coleta-2026-12-02.json"), "utf8"));
const rows = fixture.creditos as ColetaCredito[];
const opts = {
  targets: [36, 48, 60, 72, 80],
  toleranceMonths: 3,
  reducedNotice: DEFAULT_REDUCED_QUOTA_NOTICE,
  coletaLabel: "coleta de 02/12 às 08:13",
};

function ok(q: ReturnType<typeof buildConsorcioQuote>) {
  if (q.status !== "ok") throw new Error(`status ${q.status}`);
  return q;
}

describe("buildConsorcioQuote", () => {
  it("prazos-alvo usam o prazo mais próximo e a menor parcela (Factor ED TOP)", () => {
    const q = ok(buildConsorcioQuote(rows, "FACTOR 150 ED - 110% TOP", opts));
    expect(q.itens.map((i) => [i.prazo, i.parcela])).toEqual([
      [35, 823.6],
      [48, 620.03],
      [60, 511.28],
      [75, 427.92],
      [80, 403.43],
    ]);
    expect(q.menor_parcela).toMatchObject({ prazo: 80, parcela: 403.43, valor_credito: 23428 });
    expect(q.parcela_reduzida_ate_contemplacao).toBeNull();
  });

  it("FZ15 sem TOP (equivalente da CG 160 Titan)", () => {
    const q = ok(buildConsorcioQuote(rows, "FZ15 FAZER ABS", opts));
    expect(q.itens.find((i) => i.prazo === 60)!.parcela).toBe(530.73);
    expect(q.menor_parcela!.valor_credito).toBe(24319);
  });

  it("MT-03 tem 36/47/60/72 e não 80", () => {
    const q = ok(buildConsorcioQuote(rows, "MT 03 ABS CONNECTED - TOP 110%", opts));
    expect(q.itens.map((i) => i.prazo)).toEqual([36, 47, 60, 72]);
  });

  it("cota reduzida vai para bloco separado com aviso preenchido", () => {
    const q = ok(buildConsorcioQuote(rows, "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)", { ...opts, targets: [] }));
    expect(q.itens).toEqual([]);
    expect(q.menor_parcela).toBeNull();
    expect(q.parcela_reduzida_ate_contemplacao!.itens[0]).toMatchObject({
      prazo: 60,
      parcela: 555.62,
      credito_ate_contemplacao: 26600,
      credito_cheio: 38000,
      reajuste: "IPCA",
    });
    // Campo genérico valor_credito nunca carrega o crédito cheio numa cota reduzida.
    for (const i of q.parcela_reduzida_ate_contemplacao!.itens) expect(i.valor_credito).toBe(i.credito_ate_contemplacao);
    expect(q.parcela_reduzida_ate_contemplacao!.itens[0]!.valor_credito).toBe(26600);
    expect(q.parcela_reduzida_ate_contemplacao!.aviso).toContain("R$ 26.600,00");
    expect(q.parcela_reduzida_ate_contemplacao!.aviso).toContain("R$ 38.000,00");
  });

  it("'FLUO - 70%' não é cota reduzida", () => {
    const q = ok(buildConsorcioQuote(rows, "FLUO ABS HYBRID CONNECTED - 70%", opts));
    expect(q.parcela_reduzida_ate_contemplacao).toBeNull();
  });

  it("bem inexistente devolve bem_sem_vagas", () => {
    expect(buildConsorcioQuote(rows, "BROS 160", opts)).toEqual({
      status: "bem_sem_vagas",
      coleta: "coleta de 02/12 às 08:13",
    });
  });

  it("passa a observação adiante e, sem alvos, devolve só o menor prazo", () => {
    const q = ok(buildConsorcioQuote(rows, "FACTOR 150 ED - 110% TOP", { ...opts, targets: [], observacao: "obs" }));
    expect(q.observacao).toBe("obs");
    expect(q.itens.map((i) => [i.prazo, i.parcela])).toEqual([[20, 1356.01]]);
  });

  it("prazo pedido indisponível: devolve o prazo disponível mais próximo e marca prazo_solicitado_disponivel false", () => {
    // MT-03: prazos 36..72; 100 meses está a mais de 3 meses de qualquer um. O mais próximo é 72 (não o menor, 36).
    const q = ok(buildConsorcioQuote(rows, "MT 03 ABS CONNECTED - TOP 110%", { ...opts, prazoSolicitado: 100 }));
    expect(q.itens.map((i) => i.prazo)).toEqual([72]);
    expect(q.prazo_solicitado_disponivel).toBe(false);
  });

  it("prazo pedido disponível (dentro da tolerância): prazo_solicitado_disponivel true", () => {
    const q = ok(buildConsorcioQuote(rows, "MT 03 ABS CONNECTED - TOP 110%", { ...opts, prazoSolicitado: 46 }));
    expect(q.itens.map((i) => i.prazo)).toEqual([47]);
    expect(q.prazo_solicitado_disponivel).toBe(true);
  });

  it("sem prazo pedido: prazo_solicitado_disponivel ausente", () => {
    const q = ok(buildConsorcioQuote(rows, "MT 03 ABS CONNECTED - TOP 110%", opts));
    expect(q).not.toHaveProperty("prazo_solicitado_disponivel");
  });
});

describe("matchConsorcioRule / normalizeModelText", () => {
  it("casa modelo com ruído e prefere a regra mais específica", () => {
    const rules = [
      { id: "1", label: "FZ15", aliases: ["fazer 150"], site_bem: "FZ15 FAZER ABS - 110% TOP", produto: "Motocicletas", observacao: null, ativo: true },
      { id: "2", label: "CG 160 Titan", aliases: ["titan 160", "cg titan"], site_bem: "FZ15 FAZER ABS", produto: "Motocicletas", observacao: null, ativo: true },
      { id: "3", label: "Aerox", aliases: [], site_bem: "AEROX ABS CONNECTED – 110% TOP", produto: "Motocicletas", observacao: null, ativo: false },
    ];
    expect(matchConsorcioRule(rules, "quero a TITAN 160 2025 vermelha")!.id).toBe("2");
    expect(matchConsorcioRule(rules, "Fazer 150 ABS")!.id).toBe("1");
    expect(matchConsorcioRule(rules, "ÁEROX")).toBeNull();
  });

  it("normaliza travessão e acento", () => {
    expect(normalizeModelText("AEROX ABS CONNECTED – 110% TOP")).toBe("aerox abs connected 110 top");
  });
});

describe("helpers", () => {
  it("selectBensByCredit escolhe os mais próximos do produto", () => {
    expect(selectBensByCredit(rows, "Automóveis", 38000, 3)).toEqual([
      "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)",
      "AUTOMÓVEL R$ 37.000,00",
      "AUTOMÓVEL R$ 39.000,00",
    ]);
  });

  it("isColetaStale", () => {
    expect(isColetaStale("2026-12-02T08:14:05-03:00", "2026-12-03T20:13:00-03:00", 36)).toBe(false);
    expect(isColetaStale("2026-12-02T08:14:05-03:00", "2026-12-03T21:15:00-03:00", 36)).toBe(true);
    expect(isColetaStale(null, "2026-12-03T10:00:00-03:00", 36)).toBe(true);
  });

  it("formatColetaLabel em horário de Brasília", () => {
    expect(formatColetaLabel("2026-12-02T11:13:56.073624+00:00")).toBe("coleta de 02/12 às 08:13");
  });

  it("formatBRL e renderReducedNotice", () => {
    expect(formatBRL(1234.5)).toBe("R$ 1.234,50");
    expect(renderReducedNotice("{credito_ate_contemplacao}/{credito_cheio}", { credito_ate_contemplacao: 26600, credito_cheio: 38000 })).toBe("R$ 26.600,00/R$ 38.000,00");
  });
});
