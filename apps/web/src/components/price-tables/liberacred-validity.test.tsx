import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ValidityNote } from "./liberacred-validity";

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
  it("vigência no futuro: ainda não vale", () => {
    const out = renderToStaticMarkup(<ValidityNote vigenteEm="2027-12-01" createdAt="2026-12-03T14:00:00Z" maxAgeDays={30} today="2026-12-03" />);
    expect(out).toContain("Ainda não vale: a vigência começa em 01/12/2027");
  });
});
