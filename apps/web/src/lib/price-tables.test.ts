import { describe, expect, it } from "vitest";
import { canPublish, formatPrazos, parseDecimal, parsePrazos, pendingFlags, ruleWarning, type LiberaCredTable } from "./price-tables";

const base: LiberaCredTable = {
  id: "t1",
  programa: "Yamaha 0 km",
  status: "draft",
  vigente_em: "2026-01-08",
  conditions_text: "",
  source_pdf_path: null,
  extraction_flags: [],
  acknowledged_flags: [],
  published_at: null,
  created_at: "2026-12-03T00:00:00Z",
  rows: [],
};
const alerta = { id: "variacao:FZ15:30:18", level: "alerta" as const, modelo: "FZ15", message: "mudou" };
const erro = { id: "entrada:FZ15:30", level: "erro" as const, modelo: "FZ15", message: "não bate" };

describe("parsePrazos", () => {
  it("ordena e remove repetidos", () => expect(parsePrazos("80, 36 48 48")).toEqual([36, 48, 80]));
  it("texto inválido vira null", () => expect(parsePrazos("abc")).toBeNull());
  it("zero, negativo e decimal são inválidos", () => {
    expect(parsePrazos("0 12")).toBeNull();
    expect(parsePrazos("-3")).toBeNull();
    expect(parsePrazos("12.5")).toBeNull();
  });
  it("vazio é null", () => expect(parsePrazos("  ")).toBeNull());
});

describe("formatPrazos", () => {
  it("separa por espaço", () => expect(formatPrazos([36, 48, 60, 72, 80])).toBe("36 48 60 72 80"));
});

describe("pendingFlags / canPublish", () => {
  it("alerta não reconhecido bloqueia; reconhecido libera", () => {
    const t = { ...base, extraction_flags: [alerta] };
    expect(canPublish(t)).toBe(false);
    expect(pendingFlags(t)).toEqual([alerta]);
    const ok = { ...t, acknowledged_flags: [alerta.id] };
    expect(canPublish(ok)).toBe(true);
    expect(pendingFlags(ok)).toEqual([]);
  });
  it("erro sempre bloqueia, mesmo reconhecido", () => {
    const t = { ...base, extraction_flags: [erro], acknowledged_flags: [erro.id] };
    expect(canPublish(t)).toBe(false);
    expect(pendingFlags(t)).toEqual([erro]);
  });
  it("sem alertas publica", () => expect(canPublish(base)).toBe(true));
  it("não publica o que não é rascunho", () => expect(canPublish({ ...base, status: "published" })).toBe(false));
});

describe("ruleWarning", () => {
  it("avisa quando o bem saiu do site", () => expect(ruleWarning({ bem_no_site: false })).toBe("Bem não está mais no site"));
  it("sem aviso quando está no site", () => expect(ruleWarning({ bem_no_site: true })).toBeNull());
});

describe("parseDecimal", () => {
  it("1.234,56 → 1234.56", () => expect(parseDecimal("1.234,56")).toBe(1234.56));
  it("1234,5 → 1234.5", () => expect(parseDecimal("1234,5")).toBe(1234.5));
  it("15.990 → 15990 (ponto de milhar)", () => expect(parseDecimal("15.990")).toBe(15990));
  it("12.5 → 12.5", () => expect(parseDecimal("12.5")).toBe(12.5));
  it("inválido → null", () => {
    expect(parseDecimal("abc")).toBeNull();
    expect(parseDecimal("")).toBeNull();
  });
});
