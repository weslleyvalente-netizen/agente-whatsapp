import { describe, expect, it } from "vitest";
import { DEFAULT_PRICE_TABLE_SETTINGS } from "@aula-agente/shared";
import {
  buildSettings,
  canPublish,
  countModelos,
  defaultManualPrograma,
  formatCreditoCell,
  formatPrazos,
  parseDecimal,
  parsePrazos,
  pendingFlags,
  programaWarning,
  publishBlockers,
  ruleWarning,
  type LiberaCredTable, liberaCredValidity } from "./price-tables";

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
  rows: [{ modelo: "FZ15", valor_base: 1000, entrada_pct: 30, valor_entrada: 300, parcelas: { "12": 100 } }],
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
  it("sem linhas não publica e explica", () => {
    const t = { ...base, rows: [] };
    expect(canPublish(t)).toBe(false);
    expect(publishBlockers(t)).toEqual(["Adicione ao menos uma linha e salve."]);
  });
  it("sem vigência não publica e explica", () => {
    const t = { ...base, vigente_em: null };
    expect(canPublish(t)).toBe(false);
    expect(publishBlockers(t)).toEqual(["Informe a data de vigência e salve."]);
  });
  it("pendências entram na explicação", () => {
    expect(publishBlockers({ ...base, extraction_flags: [alerta, erro] })).toEqual(["2 pendência(s) nas conferências automáticas."]);
    expect(publishBlockers(base)).toEqual([]);
  });
});

describe("programaWarning / defaultManualPrograma", () => {
  const pub = (programa: string): LiberaCredTable => ({ ...base, id: programa, programa, status: "published" });
  it("avisa quando o programa difere da única vigente", () => {
    expect(programaWarning("Libera Cred 12x", [pub("Libera Cred Yamaha 0 km")])).toBe(
      "Já existe a tabela vigente 'Libera Cred Yamaha 0 km'. Esta vai ficar vigente junto; arquive a outra se ela foi substituída.",
    );
  });
  it("não avisa quando o programa é o mesmo de uma vigente, nem sem vigentes", () => {
    expect(programaWarning(" Libera Cred Yamaha 0 km ", [pub("Libera Cred Yamaha 0 km")])).toBeNull();
    expect(programaWarning("Qualquer", [])).toBeNull();
  });
  it("com várias vigentes, cita todas", () => {
    expect(programaWarning("Novo", [pub("A"), pub("B")])).toBe(
      "Já existem as tabelas vigentes 'A' e 'B'. Esta vai ficar vigente junto; arquive a que foi substituída.",
    );
  });
  it("criar à mão usa o nome da única vigente; senão o padrão", () => {
    expect(defaultManualPrograma([pub("Libera Cred X")])).toBe("Libera Cred X");
    expect(defaultManualPrograma([])).toBe("Libera Cred Yamaha 0 km");
    expect(defaultManualPrograma([pub("A"), pub("B")])).toBe("Libera Cred Yamaha 0 km");
  });
});

describe("countModelos", () => {
  it("conta modelos distintos, não linhas", () => {
    const r = (modelo: string, entrada_pct: number) => ({ modelo, valor_base: 1, entrada_pct, valor_entrada: 1, parcelas: {} });
    expect(countModelos([r("FZ25", 30), r("FZ25", 40), r("FZ15", 30)])).toBe(2);
  });
});

describe("formatCreditoCell", () => {
  it("normal: só o crédito", () => expect(formatCreditoCell({ valor_credito: 24319 })).toBe("R$ 24.319,00"));
  it("reduzida: crédito efetivo e o cheio rotulado", () =>
    expect(formatCreditoCell({ valor_credito: 26600, credito_cheio: 38000 })).toBe("R$ 26.600,00 (crédito cheio R$ 38.000,00)"));
});

describe("buildSettings", () => {
  const form = { prazos: { Motocicletas: "36 48" }, maxAgeHours: "24", alertPct: "12,5", notice: DEFAULT_PRICE_TABLE_SETTINGS.reduced_quota_notice };
  it("monta as configurações com os quatro campos editáveis", () => {
    expect(buildSettings(form)).toEqual({
      settings: { consorcio_prazos: { Motocicletas: [36, 48] }, consorcio_max_age_hours: 24, liberacred_change_alert_pct: 12.5, reduced_quota_notice: form.notice },
    });
  });
  it("idade da coleta precisa ser inteiro positivo até 168", () => {
    for (const v of ["0", "-1", "abc", "1,5", "200", ""]) expect(buildSettings({ ...form, maxAgeHours: v })).toEqual({ error: "Idade máxima da coleta inválida: use horas inteiras de 1 a 168." });
  });
  it("alerta de variação precisa ser número positivo", () => {
    for (const v of ["0", "-3", "abc", ""]) expect(buildSettings({ ...form, alertPct: v })).toEqual({ error: "Alerta de variação inválido: use um número maior que zero." });
  });
  it("prazos inválidos", () => expect(buildSettings({ ...form, prazos: { Motocicletas: "abc" } })).toEqual({ error: "Prazos de Motocicletas inválidos. Use números inteiros separados por espaço." }));
  it("aviso sem os marcadores devolve a mensagem do schema", () =>
    expect(buildSettings({ ...form, notice: "Aviso sem nenhum marcador aqui." })).toEqual({ error: "O aviso precisa conter os marcadores {credito_ate_contemplacao} e {credito_cheio}." }));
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

describe("liberaCredValidity", () => {
  it("conta do envio: vigência 23/09 enviada em 03/12 vale até 02/01 e vence em 03/01", () => {
    const enviada = "2026-12-03T14:00:00Z";
    expect(liberaCredValidity("2026-09-23", enviada, 30, "2026-12-03")).toEqual({ state: "vale", until: "2027-01-02", expiredSince: "2027-01-03" });
    expect(liberaCredValidity("2026-09-23", enviada, 30, "2027-01-02").state).toBe("vale");
    expect(liberaCredValidity("2026-09-23", enviada, 30, "2027-01-03").state).toBe("vencida");
  });
  it("enviada em 23/09: em 03/12 está vencida desde 24/10, mesmo que publicada depois", () => {
    expect(liberaCredValidity("2026-09-23", "2026-09-23T15:00:00Z", 30, "2026-12-03")).toEqual({ state: "vencida", until: "2026-10-23", expiredSince: "2026-10-24" });
  });
  it("rascunho sem data de envio conta de hoje", () => {
    expect(liberaCredValidity("2026-09-23", null, 30, "2026-12-03")).toEqual({ state: "vale", until: "2027-01-02", expiredSince: "2027-01-03" });
  });
  it("vigência no futuro: ainda não vale", () => expect(liberaCredValidity("2027-12-01", "2026-12-03T14:00:00Z", 30, "2026-12-03").state).toBe("futura"));
  it("sem vigência ou data impossível", () => {
    expect(liberaCredValidity(null, "2026-12-03T14:00:00Z", 30, "2026-12-03").state).toBe("invalida");
    expect(liberaCredValidity("2026-02-31", "2026-12-03T14:00:00Z", 30, "2026-12-03").state).toBe("invalida");
  });
});

