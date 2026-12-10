import { describe, it, expect } from "vitest";
import {
  NAO_INFORMADO, handoffBriefingSchema, formatHandoffBriefing, fillBriefingFromQualification, type HandoffBriefing,
} from "./handoff-briefing.js";

const full: HandoffBriefing = {
  bem_desejado: "Honda CG 160 Titan",
  objetivo_compra: "Trabalhar com entregas",
  urgencia_cliente: "Precisa em até 2 semanas",
  capacidade_mensal: "Até R$ 600 por mês",
  valor_entrada_ou_lance: "R$ 3.000 guardados",
  principal_objecao: "Medo de demorar a ser liberada",
  outros_decisores: "Esposa participa da decisão",
  modalidade_recomendada: "consorcio",
  proxima_acao: "Ligar hoje à tarde e apresentar duas opções de plano",
};

describe("formatHandoffBriefing", () => {
  it("lista os nove campos com rótulos fixos, na mesma ordem", () => {
    const out = formatHandoffBriefing(full, "Cliente quer conversar com consultor");
    expect(out.split("\n")).toEqual([
      "Situação: Cliente quer conversar com consultor",
      "Bem desejado: Honda CG 160 Titan",
      "Objetivo da compra: Trabalhar com entregas",
      "Urgência do cliente: Precisa em até 2 semanas",
      "Capacidade mensal: Até R$ 600 por mês",
      "Entrada/lance disponível: R$ 3.000 guardados",
      "Principal objeção: Medo de demorar a ser liberada",
      "Outros decisores: Esposa participa da decisão",
      "Modalidade mais adequada: Consórcio",
      "Próxima ação recomendada: Ligar hoje à tarde e apresentar duas opções de plano",
    ]);
  });

  it("campo ausente, vazio ou sem informação vira 'Não informado' (nunca presume)", () => {
    const out = formatHandoffBriefing(
      { bem_desejado: "  ", objetivo_compra: "não sei", urgencia_cliente: "N/A", capacidade_mensal: "-", valor_entrada_ou_lance: undefined } as unknown as HandoffBriefing,
      "Resumo",
    );
    for (const label of ["Bem desejado", "Objetivo da compra", "Urgência do cliente", "Capacidade mensal", "Entrada/lance disponível", "Principal objeção", "Outros decisores", "Modalidade mais adequada", "Próxima ação recomendada"]) {
      expect(out).toContain(`${label}: ${NAO_INFORMADO}`);
    }
  });

  it("'nao_informado' na modalidade também aparece como Não informado", () => {
    const out = formatHandoffBriefing({ ...full, modalidade_recomendada: "nao_informado" }, "x");
    expect(out).toContain(`Modalidade mais adequada: ${NAO_INFORMADO}`);
  });

  it("cada modalidade tem rótulo legível", () => {
    const rot = (m: HandoffBriefing["modalidade_recomendada"]) => formatHandoffBriefing({ ...full, modalidade_recomendada: m }, "x").match(/Modalidade mais adequada: (.*)/)![1];
    expect(rot("financiamento")).toBe("Financiamento");
    expect(rot("libera_cred")).toBe("Libera Cred");
    expect(rot("carta_contemplada")).toBe("Carta contemplada");
    expect(rot("a_vista")).toBe("À vista");
  });

  it("sem briefing devolve só o resumo original (comportamento anterior)", () => {
    expect(formatHandoffBriefing(undefined, "Cliente quer negociar")).toBe("Cliente quer negociar");
  });

  it("limita cada campo a 300 caracteres e remove quebras de linha (um campo não vira vários)", () => {
    const out = formatHandoffBriefing({ ...full, principal_objecao: "a\nb\r\nc " + "x".repeat(500) }, "r");
    const line = out.split("\n").find((l) => l.startsWith("Principal objeção:"))!;
    expect(line.length).toBeLessThanOrEqual("Principal objeção: ".length + 300);
    expect(out.split("\n")).toHaveLength(10);
  });
});

describe("handoffBriefingSchema", () => {
  it("todos os campos são opcionais (a IA só preenche o que o cliente disse)", () => {
    expect(handoffBriefingSchema.safeParse({}).success).toBe(true);
  });
  it("rejeita modalidade fora da lista", () => {
    expect(handoffBriefingSchema.safeParse({ modalidade_recomendada: "troca" }).success).toBe(false);
  });
});

describe("fillBriefingFromQualification", () => {
  const q = {
    product_model: "CG 160", product_interest: null, usage_purpose: "entregas", urgency: "immediate" as const,
    down_payment_amount: 3000, bid_amount: null, target_installment_amount: 600, attendance_type: "consortium" as const,
    next_action: null,
  };
  it("preenche só o que a IA deixou em branco, com dados já registrados na conversa", () => {
    const out = fillBriefingFromQualification({ principal_objecao: "demora" }, q);
    expect(out.bem_desejado).toBe("CG 160");
    expect(out.objetivo_compra).toBe("entregas");
    expect(out.urgencia_cliente).toBe("Imediata");
    expect(out.capacidade_mensal).toBe("R$ 600,00 por mês");
    expect(out.valor_entrada_ou_lance).toBe("Entrada: R$ 3.000,00");
    expect(out.principal_objecao).toBe("demora");
  });
  it("o que a IA informou prevalece sobre o registro", () => {
    const out = fillBriefingFromQualification({ bem_desejado: "Biz 125" }, q);
    expect(out.bem_desejado).toBe("Biz 125");
  });
  it("não presume a modalidade a partir do tipo de atendimento (fica não informada)", () => {
    expect(fillBriefingFromQualification({}, q).modalidade_recomendada).toBeUndefined();
  });
  it("sem registro devolve o briefing como veio", () => {
    expect(fillBriefingFromQualification({ bem_desejado: "x" }, null)).toEqual({ bem_desejado: "x" });
  });
  it("junta entrada e lance quando os dois existem", () => {
    const out = fillBriefingFromQualification({}, { ...q, bid_amount: 2000 });
    expect(out.valor_entrada_ou_lance).toBe("Entrada: R$ 3.000,00; lance: R$ 2.000,00");
  });
});

describe("revisão independente do PR #147", () => {
  it("o corte em 300 caracteres nunca deixa meio emoji (par substituto solto)", () => {
    const campo = "a".repeat(299) + "😀" + "b";
    const txt = formatHandoffBriefing({ bem_desejado: campo }, "ok");
    const linha = txt.split("\n").find((l) => l.startsWith("Bem desejado: "))!;
    const valor = linha.slice("Bem desejado: ".length);
    expect(Array.from(valor).length).toBeLessThanOrEqual(300);
    // sem surrogate solto: re-codificar não altera o texto
    expect(new TextDecoder().decode(new TextEncoder().encode(valor))).toBe(valor);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(valor)).toBe(false);
  });

  it.each(["Não sabe", "não sei ainda", "Não definiu", "sem informação do cliente", "Nenhuma", "não mencionou"])(
    "variação de desconhecido '%s' vira Não informado e deixa a qualificação preencher",
    (v) => {
      expect(formatHandoffBriefing({ bem_desejado: v }, "ok")).toContain("Bem desejado: Não informado");
      const out = fillBriefingFromQualification({ bem_desejado: v }, {
        product_model: "CG 160", product_interest: null, usage_purpose: null, urgency: null,
        down_payment_amount: null, bid_amount: null, target_installment_amount: null, attendance_type: null, next_action: null,
      } as never);
      expect(out.bem_desejado).toBe("CG 160");
    }
  );

  it("valores zerados na qualificação não viram fato (R$ 0,00)", () => {
    const out = fillBriefingFromQualification({}, {
      product_model: null, product_interest: null, usage_purpose: null, urgency: null,
      down_payment_amount: 0, bid_amount: 0, target_installment_amount: 0, attendance_type: null, next_action: null,
    } as never);
    expect(out.valor_entrada_ou_lance).toBeUndefined();
    expect(out.capacidade_mensal).toBeUndefined();
  });

  it("texto do cliente com 'não' no meio não é confundido com vazio", () => {
    expect(formatHandoffBriefing({ principal_objecao: "não quer pagar juros" }, "ok")).toContain("Principal objeção: não quer pagar juros");
  });
});
