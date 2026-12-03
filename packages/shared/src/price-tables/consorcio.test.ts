import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  buildConsorcioQuote,
  DEFAULT_REDUCED_QUOTA_NOTICE,
  formatBRL,
  formatColetaLabel,
  formatPercentBR,
  hasReducedInstallmentSignal,
  isColetaStale,
  isReducedCreditConfirmed,
  matchConsorcioRule,
  resolveConsorcioRuleMatch,
  normalizeModelText,
  reducedCreditPercent,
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

  it("exemplo do dono: percentual calculado dos dois créditos do site, aviso com os dois créditos e sem parcela pós-contemplação", () => {
    const q = ok(buildConsorcioQuote(rows, "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)", { ...opts, targets: [] }));
    const bloco = q.parcela_reduzida_ate_contemplacao!;
    expect(bloco.itens[0]).toMatchObject({
      tipo_venda: "042 - SUPER GRUPO MASTER IPCA PR",
      prazo: 60,
      parcela: 555.62,
      credito_ate_contemplacao: 26600,
      credito_cheio: 38000,
      percentual_ate_contemplacao: 70,
    });
    expect(bloco.aviso).toBe(
      "Esta cota tem parcela reduzida até a contemplação. Até ser contemplado, o crédito considerado é de R$ 26.600,00, que corresponde a 70% do crédito cheio de R$ 38.000,00. Depois da contemplação vale o crédito cheio, e as condições dessa fase o consultor explica em detalhe.",
    );
    expect(bloco.aviso).not.toMatch(/desconto/i);
    // Nenhum campo de parcela depois da contemplação.
    expect(Object.keys(bloco.itens[0]!).filter((k) => /apos|depois|pos_contempla/i.test(k))).toEqual([]);
  });

  it("percentual vem dos valores, não do nome do bem (outro percentual no futuro)", () => {
    const base = rows.find((r) => r.bem === "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)" && r.valor_credito_efetivo != null)!;
    const bem = "AUTOMÓVEL R$40 MIL (72,5% = R$29.000 MIL)";
    const q = ok(buildConsorcioQuote([{ ...base, bem, valor_credito: 40000, valor_credito_efetivo: 29000 }], bem, { ...opts, targets: [] }));
    expect(q.parcela_reduzida_ate_contemplacao!.itens[0]!.percentual_ate_contemplacao).toBe(72.5);
    expect(q.parcela_reduzida_ate_contemplacao!.aviso).toContain("que corresponde a 72,5% do crédito cheio de R$ 40.000,00");
    // Mesmo com o nome dizendo 70%, vale a proporção dos créditos devolvidos.
    const q2 = ok(buildConsorcioQuote([{ ...base, valor_credito: 38000, valor_credito_efetivo: 30400 }], base.bem, { ...opts, targets: [] }));
    expect(q2.parcela_reduzida_ate_contemplacao!.itens[0]!.percentual_ate_contemplacao).toBe(80);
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

describe("cota reduzida sem crédito até a contemplação confirmado", () => {
  const BLOQUEIO = { status: "requer_consultor", motivo: "cota_reduzida_sem_credito_confirmado", coleta: "coleta de 02/12 às 08:13" };
  const semEfetivo = (bem: string, efetivo: number | null = null) =>
    rows.map((r) => (r.bem === bem ? { ...r, valor_credito_efetivo: efetivo } : r));

  it("imóvel 'PARCELA REDUZIDA 70%' sem o crédito efetivo: bloqueia em vez de cotar como normal", () => {
    // Linha real da coleta de 03/12 (o arquivo de exemplo não tem imóveis), sem o crédito até a contemplação.
    const bem = "IMÓVEL R$100MIL (70% = R$70.000 MIL)";
    const imovel: ColetaCredito = {
      produto: "Imóveis", grupo: "001234 - A", bem, valor_credito: 100000, valor_credito_efetivo: 70000, taxa_adm_pct: 22,
      tipo_venda: "027 - IMÓVEL PARCELA REDUZIDA 70%", prazo_contratado: 200, vagas: 10, parcela: 420.5,
    };
    expect(ok(buildConsorcioQuote([imovel], bem, opts)).parcela_reduzida_ate_contemplacao!.itens[0]!.credito_ate_contemplacao).toBe(70000);
    expect(buildConsorcioQuote([{ ...imovel, valor_credito_efetivo: null }], bem, opts)).toEqual(BLOQUEIO);
    // Mesmo com um nome de bem sem "(70% = ...)", o tipo de venda basta.
    expect(buildConsorcioQuote([{ ...imovel, bem: "IMÓVEL R$100MIL", valor_credito_efetivo: null }], "IMÓVEL R$100MIL", opts)).toEqual(BLOQUEIO);
  });

  it("automóvel '(70% = R$ ...)' do tipo '... IPCA PR' sem o crédito efetivo: bloqueia", () => {
    const bem = "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)";
    expect(buildConsorcioQuote(semEfetivo(bem), bem, { ...opts, targets: [] })).toEqual(BLOQUEIO);
  });

  it("crédito efetivo igual ou maior que o cheio não é confirmação: bloqueia", () => {
    const bem = "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)";
    expect(buildConsorcioQuote(semEfetivo(bem, 38000), bem, opts)).toEqual(BLOQUEIO);
    expect(buildConsorcioQuote(semEfetivo(bem, 40000), bem, opts)).toEqual(BLOQUEIO);
  });

  it("basta uma linha do bem sem confirmação para bloquear o bem inteiro", () => {
    const bem = "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)";
    let first = true;
    const mixed = rows.map((r) => {
      if (r.bem !== bem || r.vagas <= 0 || !first) return r;
      first = false;
      return { ...r, valor_credito_efetivo: null };
    });
    expect(buildConsorcioQuote(mixed, bem, opts)).toEqual(BLOQUEIO);
  });

  it("percentual solto no nome não é sinal de parcela reduzida", () => {
    for (const r of [
      { bem: "FZ25 FAZER ABS - 110% TOP", tipo_venda: "038 - SUPER GRUPO MASTER" },
      { bem: "FLUO ABS HYBRID CONNECTED - 70%", tipo_venda: "037 - SUPER GRUPO MEGA" },
      { bem: "50% - ARGO DRIVE 1.0 6V FLEX", tipo_venda: "038 - SUPER GRUPO MASTER" },
      { bem: "MOBI LIKE 1.0 FIRE FLEX 5P. - 33%", tipo_venda: "038 - SUPER GRUPO MASTER" },
      { bem: "CAMINHÃO R$ 270.000,00", tipo_venda: "026 - IPCA CAMINHÕES" },
    ]) expect(hasReducedInstallmentSignal(r)).toBe(false);
    for (const r of [
      { bem: "IMÓVEL R$100MIL (70% = R$70.000 MIL)", tipo_venda: "027 - IMÓVEL PARCELA REDUZIDA 70%" },
      { bem: "QUALQUER", tipo_venda: "027 - IMÓVEL PARCELA REDUZIDA 70%" },
      { bem: "AUTOMÓVEL R$30 MIL", tipo_venda: "042 - SUPER GRUPO MASTER IPCA PR" },
      { bem: "AUTOMÓVEL R$30 MIL (70% = R$21 MIL)", tipo_venda: "038 - SUPER GRUPO MASTER" },
      { bem: "MOTO COM REDUTOR", tipo_venda: "037 - SUPER GRUPO MEGA" },
    ]) expect(hasReducedInstallmentSignal(r)).toBe(true);
  });

  it("percentual decimal (vírgula ou ponto) no formato '(NN% = R$ ...)' é sinal; percentual solto e TOP continuam não sendo", () => {
    const tipo = "038 - SUPER GRUPO MASTER";
    for (const bem of [
      "AUTOMÓVEL R$40 MIL (72,5% = R$29.000 MIL)",
      "AUTOMÓVEL R$40 MIL (72.5% = R$29.000 MIL)",
      "AUTOMÓVEL R$40 MIL ( 72,50 % = R$29.000 MIL)",
      "AUTOMÓVEL R$40 MIL (70% = R$28.000 MIL)",
      "AUTOMÓVEL R$40 MIL (66,7% = R$26.680 MIL)",
    ]) expect(hasReducedInstallmentSignal({ bem, tipo_venda: tipo }), bem).toBe(true);
    for (const bem of [
      "FZ25 FAZER ABS - 110% TOP",
      "MT 03 ABS CONNECTED - TOP 110%",
      "FLUO ABS HYBRID CONNECTED - 72,5%",
      "50% - ARGO DRIVE 1.0 6V FLEX",
      "AUTOMÓVEL R$40 MIL (110% TOP)",
    ]) expect(hasReducedInstallmentSignal({ bem, tipo_venda: tipo }), bem).toBe(false);
  });

  it("percentual decimal no nome do bem sem o crédito até a contemplação confirmado: bloqueia e vai ao consultor", () => {
    const base = rows.find((r) => r.valor_credito_efetivo != null)!;
    for (const bem of ["AUTOMÓVEL R$40 MIL (72,5% = R$29.000 MIL)", "AUTOMÓVEL R$40 MIL (72.5% = R$29.000 MIL)"]) {
      // Sem " PR" no tipo e sem crédito efetivo: só o nome do bem indica a redução.
      const linha = { ...base, bem, tipo_venda: "038 - SUPER GRUPO MASTER", valor_credito: 40000, valor_credito_efetivo: null };
      expect(buildConsorcioQuote([linha], bem, { ...opts, targets: [] }), bem).toEqual(BLOQUEIO);
      // Efetivo maior ou igual ao cheio não confirma.
      expect(buildConsorcioQuote([{ ...linha, valor_credito_efetivo: 40000 }], bem, opts), bem).toEqual(BLOQUEIO);
      // Confirmado: cota reduzida com o percentual calculado dos créditos.
      const q = ok(buildConsorcioQuote([{ ...linha, valor_credito_efetivo: 29000 }], bem, { ...opts, targets: [] }));
      expect(q.parcela_reduzida_ate_contemplacao!.itens[0]!.percentual_ate_contemplacao).toBe(72.5);
    }
  });

  it("crédito parcial e plano TOP com crédito efetivo nulo continuam cotados como planos normais", () => {
    for (const bem of ["FLUO ABS HYBRID CONNECTED - 70%", "MT 03 ABS CONNECTED - TOP 110%"]) {
      const q = ok(buildConsorcioQuote(rows, bem, opts));
      expect(q.parcela_reduzida_ate_contemplacao, bem).toBeNull();
      expect(q.itens.length, bem).toBeGreaterThan(0);
    }
  });

  it("na coleta real, todo plano com sinal de redução tem o crédito confirmado e nenhum plano sem sinal fica bloqueado", () => {
    const comSinal = rows.filter(hasReducedInstallmentSignal);
    expect(comSinal.length).toBeGreaterThan(0);
    for (const r of comSinal) expect(isReducedCreditConfirmed(r)).toBe(true);
    for (const r of rows.filter((x) => x.valor_credito_efetivo != null)) expect(hasReducedInstallmentSignal(r)).toBe(true);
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

  it("resolveConsorcioRuleMatch: confirma antes de cotar quando há mais de um modelo ou versão possível", () => {
    const r = (id: string, label: string, aliases: string[], ativo = true) =>
      ({ id, label, aliases, site_bem: label.toUpperCase(), produto: "Motocicletas", observacao: null, ativo });
    const rules = [
      r("ed", "Factor 150 ED", ["factor 150", "factor ed", "factor"]),
      r("dx", "Factor 150 DX", ["factor dx", "factor 150 dx"]),
      r("cs", "Crosser S", ["crosser s", "crosser 150 s"]),
      r("cz", "Crosser Z", ["crosser z", "crosser 150 z"]),
      r("fz15", "FZ15 Fazer", ["fz15", "fazer 150"]),
      r("fz25", "FZ25 Fazer", ["fz25", "fazer 250"]),
      r("mt03", "MT-03", ["mt 03", "mt03"]),
      r("mt07", "MT-07", ["mt 07", "mt07"]),
      r("titan", "CG 160 Titan (Honda)", ["cg 160 titan", "titan 160", "cg titan", "titan"]),
      r("fan", "CG 160 Fan (Honda)", ["cg 160 fan", "fan 160", "cg fan", "fan"]),
      { ...r("nmax", "NMAX", ["nmax", "n max"]), site_bem: "NMAX CONNECTED 160 ABS - 110% TOP" },
      r("off", "Aerox", ["aerox"], false),
    ];
    const ids = (t: string) => {
      const m = resolveConsorcioRuleMatch(rules, t);
      return m.kind === "unico" ? m.rule.id : m.kind === "ambiguo" ? m.rules.map((x) => x.id).sort() : null;
    };
    // ambíguos: pergunta ao cliente
    expect(ids("Factor")).toEqual(["dx", "ed"]);
    expect(ids("Factor 150")).toEqual(["dx", "ed"]);
    expect(ids("crosser")).toEqual(["cs", "cz"]);
    expect(ids("crosser 150")).toEqual(["cs", "cz"]);
    expect(ids("Fazer")).toEqual(["fz15", "fz25"]);
    expect(ids("MT")).toEqual(["mt03", "mt07"]);
    expect(ids("CG 160")).toEqual(["fan", "titan"]);
    expect(ids("titan ou fan")).toEqual(["fan", "titan"]);
    // únicos: cota direto
    expect(ids("Factor 150 DX")).toBe("dx");
    expect(ids("factor ed")).toBe("ed");
    expect(ids("Yamaha Factor 150 ED 2026")).toBe("ed");
    expect(ids("fazer 250")).toBe("fz25");
    expect(ids("MT-03")).toBe("mt03");
    expect(ids("quero a TITAN 160 2025 vermelha")).toBe("titan");
    expect(ids("cg 160 fan")).toBe("fan");
    expect(ids("nmax 160")).toBe("nmax");
    // nenhum: regra inativa ou modelo desconhecido
    expect(ids("Aerox")).toBeNull();
    expect(ids("Bros 160")).toBeNull();
    expect(ids("160")).toBeNull();
    expect(ids("Bros")).toBeNull();
  });

  it("resolveConsorcioRuleMatch: número de modelo que a regra não tem nunca vira outro modelo (ano não conta)", () => {
    const r = (id: string, label: string, aliases: string[], site_bem: string) =>
      ({ id, label, aliases, site_bem, produto: "Motocicletas", observacao: null, ativo: true });
    const rules = [
      r("t7", "Tracer 7", ["tracer 7", "tracer"], "TRACER 7"),
      r("x", "XMAX 300", ["xmax", "x max"], "XMAX 300 CONNECTED"),
      r("l", "Lander 250", ["lander", "xtz 250"], "XTZ 250 LANDER ABS CONNECTED - 110% TOP"),
      r("tn", "Ténéré 700", ["tenere 700", "tenere"], "TÉNÉRÉ 700"),
      r("n", "NMAX", ["nmax", "n max"], "NMAX CONNECTED 160 ABS - 110% TOP"),
      r("m3", "MT-03", ["mt 03", "mt03"], "MT 03 ABS CONNECTED"),
      r("m7", "MT-07", ["mt 07", "mt07"], "MT 07 ABS CONNECTED"),
      r("fan", "CG 160 Fan (Honda)", ["cg 160 fan", "fan"], "FACTOR 150 ED"),
    ];
    const kind = (t: string) => {
      const m = resolveConsorcioRuleMatch(rules, t);
      return m.kind === "unico" ? m.rule.id : m.kind === "ambiguo" ? m.rules.map((x) => x.id).sort() : null;
    };
    expect(kind("Tracer 9 GT")).toBeNull();
    expect(kind("XMAX 250")).toBeNull();
    expect(kind("Lander 300")).toBeNull();
    expect(kind("Ténéré 1200")).toBeNull();
    expect(kind("MT-09")).toBeNull();
    expect(kind("Fan 125")).toBeNull();
    // continuam certos
    expect(kind("Tracer")).toBe("t7");
    expect(kind("XMAX 300 2025")).toBe("x");
    expect(kind("NMAX 160")).toBe("n");
    expect(kind("Lander 250")).toBe("l");
    expect(kind("cg 160 fan 2024")).toBe("fan");
    expect(kind("MT")).toEqual(["m3", "m7"]);
    // Frase inteira com outros números falha do lado seguro (sem cotar errado); a ferramenta pede só o nome do modelo.
    expect(kind("Lander 250 em 60 meses")).toBeNull();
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
    expect(renderReducedNotice("{percentual_ate_contemplacao}", { credito_ate_contemplacao: 26600, credito_cheio: 38000 })).toBe("70%");
  });

  it("reducedCreditPercent e formatPercentBR", () => {
    expect(reducedCreditPercent(26600, 38000)).toBe(70);
    expect(reducedCreditPercent(29000, 40000)).toBe(72.5);
    expect(reducedCreditPercent(20000, 30000)).toBe(66.7);
    expect(formatPercentBR(70)).toBe("70%");
    expect(formatPercentBR(66.7)).toBe("66,7%");
  });

  it("percentual nunca chega a 0% nem a 100% quando o crédito até a contemplação é menor que o cheio", () => {
    expect(reducedCreditPercent(37990, 38000)).toBe(99.9);
    expect(reducedCreditPercent(37999, 38000)).toBe(99.9);
    expect(reducedCreditPercent(1, 38000)).toBe(0.1);
    expect(reducedCreditPercent(30, 38000)).toBe(0.1);
    expect(reducedCreditPercent(38000, 38000)).toBe(100);
    expect(formatPercentBR(reducedCreditPercent(37990, 38000))).toBe("99,9%");
    expect(formatPercentBR(reducedCreditPercent(1, 38000))).toBe("0,1%");
    expect(renderReducedNotice("{percentual_ate_contemplacao}", { credito_ate_contemplacao: 37990, credito_cheio: 38000 })).toBe("99,9%");
  });

  it("percentual do item e do aviso vêm só dos créditos, também nos extremos", () => {
    const base = rows.find((r) => r.valor_credito_efetivo != null)!;
    const bem = "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)";
    const q = ok(buildConsorcioQuote([{ ...base, bem, valor_credito: 38000, valor_credito_efetivo: 37990 }], bem, { ...opts, targets: [] }));
    expect(q.parcela_reduzida_ate_contemplacao!.itens[0]!.percentual_ate_contemplacao).toBe(99.9);
    expect(q.parcela_reduzida_ate_contemplacao!.aviso).toContain("corresponde a 99,9% do crédito cheio");
    expect(q.parcela_reduzida_ate_contemplacao!.aviso).not.toContain("70%");
  });
});
