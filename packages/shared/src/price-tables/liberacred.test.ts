import { describe, it, expect } from "vitest";
import { checkLiberaCredDraft, liberaCredDraftUpdateSchema, parseBrNumber, DEFAULT_PRICE_TABLE_SETTINGS, priceTableSettingsSchema } from "./liberacred.js";
import { toolsConfigSchema } from "../schemas/agent.js";

const fz25 = (o = {}) => ({ modelo: "FZ25 FAZER ABS", valor_base: 29842.2, entrada_pct: 30, valor_entrada: 8952.66, parcelas: { "12": 946.64, "18": 637.23 }, ...o });

describe("checkLiberaCredDraft", () => {
  it("tabela correta não gera alertas", () => {
    expect(checkLiberaCredDraft({ vigente_em: "2026-01-08", rows: [fz25()] }, null, 15)).toEqual([]);
  });
  it("entrada que não bate com base × % é erro", () => {
    const f = checkLiberaCredDraft({ vigente_em: "2026-01-08", rows: [fz25({ valor_entrada: 8925.66 })] }, null, 15);
    expect(f).toEqual([expect.objectContaining({ id: "entrada:FZ25 FAZER ABS:30", level: "erro" })]);
  });
  it("parcela que não diminui com o prazo é erro", () => {
    expect(checkLiberaCredDraft({ vigente_em: "2026-01-08", rows: [fz25({ parcelas: { "12": 600, "18": 637.23 } })] }, null, 15)[0].level).toBe("erro");
  });
  it("variação acima do limite, modelo sumido e vigência mais antiga são alertas", () => {
    const prev = { vigente_em: "2026-09-23", rows: [fz25(), fz25({ modelo: "TTR 230" })] };
    const ids = checkLiberaCredDraft({ vigente_em: "2026-01-08", rows: [fz25({ parcelas: { "12": 1100, "18": 637.23 } })] }, prev, 15).map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(["variacao:FZ25 FAZER ABS:30:12", "sumiu:TTR 230", "vigencia-antiga"]));
  });
  it("sem vigência é erro", () => {
    expect(checkLiberaCredDraft({ vigente_em: null, rows: [fz25()] }, null, 15).map((f) => f.id)).toContain("sem-vigencia");
  });
  it("valor não positivo é erro defensivo e entrada_pct nulo usa '-'", () => {
    const f = checkLiberaCredDraft({ vigente_em: "2026-01-08", rows: [fz25({ entrada_pct: null, parcelas: { "12": 0 } })] }, null, 15);
    expect(f.map((x) => x.id)).toContain("valor-invalido:FZ25 FAZER ABS:-");
  });
});

describe("parseBrNumber", () => {
  it("converte formatos brasileiros", () => {
    expect(parseBrNumber("R$ 1.234,56")).toBe(1234.56);
    expect(parseBrNumber("30%")).toBe(30);
    expect(parseBrNumber("8.952,66")).toBe(8952.66);
    expect(parseBrNumber("8.952")).toBe(8952);
    expect(parseBrNumber("946.64")).toBe(946.64);
    expect(parseBrNumber(12)).toBe(12);
    expect(parseBrNumber("")).toBeNull();
    expect(parseBrNumber("abc")).toBeNull();
  });
});

describe("settings e tools", () => {
  it("padrões válidos", () => {
    expect(priceTableSettingsSchema.parse(DEFAULT_PRICE_TABLE_SETTINGS)).toEqual(DEFAULT_PRICE_TABLE_SETTINGS);
    expect(DEFAULT_PRICE_TABLE_SETTINGS.consorcio_max_age_hours).toBe(36);
  });
  it("aviso da cota reduzida precisa dos dois marcadores", () => {
    const semCheio = { ...DEFAULT_PRICE_TABLE_SETTINGS, reduced_quota_notice: "Crédito até a contemplação: {credito_ate_contemplacao}." };
    const r = priceTableSettingsSchema.safeParse(semCheio);
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]!.path).toEqual(["reduced_quota_notice"]);
    expect(r.error!.issues[0]!.message).toBe("O aviso precisa conter os marcadores {credito_ate_contemplacao} e {credito_cheio}.");
    const semAte = { ...DEFAULT_PRICE_TABLE_SETTINGS, reduced_quota_notice: "Crédito cheio do plano: {credito_cheio}." };
    expect(priceTableSettingsSchema.safeParse(semAte).success).toBe(false);
    const ok = { ...DEFAULT_PRICE_TABLE_SETTINGS, reduced_quota_notice: "Até: {credito_ate_contemplacao}; cheio: {credito_cheio}." };
    expect(priceTableSettingsSchema.safeParse(ok).success).toBe(true);
  });
  it("toolsConfigSchema liga as consultas desligadas por padrão", () => {
    const t = toolsConfigSchema.parse({});
    expect(t.consult_consorcio).toBe(false);
    expect(t.consult_liberacred).toBe(false);
  });
});

describe("checkLiberaCredDraft: data de vigência", () => {
  const row = { modelo: "FZ25", valor_base: 1000, entrada_pct: 30, valor_entrada: 300, parcelas: { "12": 100, "18": 70 } };
  it("vigência no futuro: alerta (a MarIAna só usa a partir dessa data)", () => {
    const f = checkLiberaCredDraft({ vigente_em: "2027-12-01", rows: [row] }, null, 15, "2026-12-03");
    expect(f).toEqual([expect.objectContaining({ id: "vigencia-futura:2027-12-01", level: "alerta" })]);
  });
  it("data impossível: erro", () => {
    const f = checkLiberaCredDraft({ vigente_em: "2026-02-31", rows: [row] }, null, 15, "2026-12-03");
    expect(f).toEqual([expect.objectContaining({ id: "vigencia-invalida", level: "erro" })]);
  });
  it("vigência de hoje ou passada: sem alerta de data", () => {
    expect(checkLiberaCredDraft({ vigente_em: "2026-12-03", rows: [row] }, null, 15, "2026-12-03")).toEqual([]);
  });
  it("schema de atualização recusa data impossível", () => {
    const base = { programa: "P", conditions_text: "", rows: [row], acknowledged_flags: [] };
    expect(liberaCredDraftUpdateSchema.safeParse({ ...base, vigente_em: "2026-02-31" }).success).toBe(false);
    expect(liberaCredDraftUpdateSchema.safeParse({ ...base, vigente_em: "2026-02-28" }).success).toBe(true);
  });
});

