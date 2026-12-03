import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ValidityNote } from "./liberacred-validity";

describe("ValidityNote", () => {
  it("tabela vencida: avisa desde quando e que a MarIAna não cota", () => {
    const out = renderToStaticMarkup(<ValidityNote vigenteEm="2026-09-23" maxAgeDays={30} today="2026-12-03" />);
    expect(out).toContain("Vencida para a MarIAna desde 23/10/2026");
    expect(out).toContain("Ela não cota por esta tabela");
  });
  it("tabela dentro do limite: mostra até quando vale", () => {
    const out = renderToStaticMarkup(<ValidityNote vigenteEm="2026-11-20" maxAgeDays={30} today="2026-12-03" />);
    expect(out).toContain("Vale para a MarIAna até 20/12/2026");
  });
});
