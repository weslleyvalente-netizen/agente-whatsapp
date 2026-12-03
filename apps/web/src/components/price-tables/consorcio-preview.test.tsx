import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConsorcioQuote } from "@aula-agente/shared";
import { QuoteView } from "./consorcio-preview";

const item = { prazo: 60, parcela: 555.62, valor_credito: 26600, taxa_adm_pct: 18, tipo_venda: "IPCA", grupo: "G1", vagas: 3, reajuste: "IPCA" as const };
const quote: ConsorcioQuote = {
  status: "ok",
  bem: "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)",
  produto: "Automóveis",
  coleta: "coleta de 02/12 às 08:13",
  itens: [],
  menor_parcela: null,
  parcela_reduzida_ate_contemplacao: { aviso: "aviso", itens: [{ ...item, credito_ate_contemplacao: 26600, credito_cheio: 38000, percentual_ate_contemplacao: 70 }] },
  observacao: null,
};

describe("QuoteView", () => {
  it("cita a coleta sem repetir a palavra", () => {
    const out = renderToStaticMarkup(<QuoteView quote={quote} />);
    expect(out).toContain("coleta de 02/12 às 08:13");
    expect(out).not.toContain("coleta coleta");
  });
  it("cota reduzida: coluna Crédito mostra o efetivo e o cheio rotulado", () => {
    const out = renderToStaticMarkup(<QuoteView quote={quote} />);
    expect(out).toContain("R$ 26.600,00 (crédito cheio R$ 38.000,00)");
  });
  it("ambíguo: lista os modelos possíveis, sem valores", () => {
    const out = renderToStaticMarkup(<QuoteView quote={{ status: "ambiguo", coleta: "coleta de 02/12 às 08:13", modelos_possiveis: ["Factor 150 DX", "Factor 150 ED"] }} />);
    expect(out).toContain("Factor 150 DX, Factor 150 ED");
    expect(out).not.toContain("R$");
  });
});
