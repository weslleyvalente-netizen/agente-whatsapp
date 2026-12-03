import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ValidityConfirmationRecord, ValidityDates, ValidityNote } from "./liberacred-validity";

describe("ValidityNote", () => {
  it("tabela enviada há mais de 30 dias: avisa desde quando e que a MarIAna não cota", () => {
    const out = renderToStaticMarkup(<ValidityNote vigenteEm="2026-09-23" createdAt="2026-09-23T15:00:00Z" maxAgeDays={30} today="2026-12-03" />);
    expect(out).toContain("Vencida para a MarIAna desde 24/10/2026");
    expect(out).toContain("30 dias contados do envio da tabela");
    expect(out).toContain("Ela não cota por esta tabela");
  });
  it("vigência antiga enviada hoje: vale 30 dias a partir do envio", () => {
    const out = renderToStaticMarkup(<ValidityNote vigenteEm="2026-09-23" createdAt="2026-12-03T14:00:00Z" maxAgeDays={30} today="2026-12-03" />);
    expect(out).toContain("Vale para a MarIAna até 02/01/2027 (30 dias contados do envio da tabela)");
  });
  it("vigência no futuro dentro da validade: ainda não vale e diz até quando vai valer", () => {
    const out = renderToStaticMarkup(<ValidityNote vigenteEm="2026-12-20" createdAt="2026-12-03T14:00:00Z" maxAgeDays={30} today="2026-12-03" />);
    expect(out).toContain("Ainda não vale: a vigência começa em 20/12/2026");
    expect(out).toContain("depois, vale até 02/01/2027");
  });
  it("vigência que começa depois do fim da validade: avisa que a tabela não vai valer", () => {
    const out = renderToStaticMarkup(<ValidityNote vigenteEm="2027-12-01" createdAt="2026-12-03T14:00:00Z" maxAgeDays={30} today="2026-12-03" />);
    expect(out).toContain("Esta tabela não vai valer: a vigência começa em 01/12/2027");
    expect(out).toContain("termina em 02/01/2027");
  });
});

describe("ValidityDates e ValidityConfirmationRecord", () => {
  it("mostra a data do documento, a data de envio e a expiração", () => {
    const out = renderToStaticMarkup(<ValidityDates vigenteEm="2026-09-23" createdAt="2026-12-03T14:00:00Z" maxAgeDays={30} />);
    expect(out).toContain("Data do documento (vigência): 23/09/2026");
    expect(out).toContain("Enviada ao CRM em: 03/12/2026");
    expect(out).toContain("Expiração: vale para a MarIAna até 02/01/2027");
  });
  it("registro da confirmação: quem, quando e qual tabela", () => {
    const conf = {
      vigente_em: "2026-09-23", enviada_em: "2026-12-03", vale_ate: "2027-01-02", confirmado_por_nome: "Weslley",
      motivos: [{ id: "vigencia-antiga" as const, message: "A vigência do documento (23/09/2026) tem mais de 30 dias na data do envio (03/12/2026)." }],
    };
    const out = renderToStaticMarkup(<ValidityConfirmationRecord at="2026-12-03T18:10:00Z" confirmation={conf} />);
    expect(out).toContain("Validade confirmada por Weslley em 03/12/2026");
    expect(out).toContain("15:10");
    expect(out).toContain("vigência de 23/09/2026, enviada em 03/12/2026, válida até 02/01/2027");
    expect(out).toContain("tem mais de 30 dias");
    expect(renderToStaticMarkup(<ValidityConfirmationRecord at={null} confirmation={null} />)).toBe("");
  });
});
