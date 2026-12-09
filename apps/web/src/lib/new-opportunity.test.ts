import { describe, expect, it } from "vitest";
import { describeInspection, describeStartResult, formatBrPhone, looksLikePhone } from "./new-opportunity";

describe("looksLikePhone", () => {
  it("aceita telefone com máscara e rejeita nome ou número curto", () => {
    expect(looksLikePhone("(62) 99650-4613")).toBe(true);
    expect(looksLikePhone("+55 62 99650-4613")).toBe(true);
    expect(looksLikePhone("62996504613")).toBe(true);
    expect(looksLikePhone("Alan")).toBe(false);
    expect(looksLikePhone("Alan 62996504613")).toBe(false);
    expect(looksLikePhone("4613")).toBe(false);
  });
});

describe("formatBrPhone", () => {
  it("formata com e sem o 9 e deixa o resto como veio", () => {
    expect(formatBrPhone("5562996504613")).toBe("(62) 99650-4613");
    expect(formatBrPhone("556296504613")).toBe("(62) 9650-4613");
    expect(formatBrPhone("14155550132")).toBe("14155550132");
  });
});

describe("describeInspection", () => {
  const contact = { id: "c", name: "Alan", phone: "556296504613" };
  it("ok verificado libera; não verificado libera com aviso", () => {
    expect(describeInspection({ status: "ok", phone: "556296504613", verified: true, contact })).toEqual({ tone: "ok", text: "Alan — (62) 9650-4613 está no WhatsApp.", canSubmit: true });
    expect(describeInspection({ status: "ok", phone: "5562996504613", verified: false, contact: null })).toMatchObject({ tone: "warn", canSubmit: true });
  });
  it("bloqueia número inválido, fora do WhatsApp, de outro vendedor e com negócio aberto", () => {
    for (const i of [
      { status: "invalid_number" }, { status: "not_on_whatsapp" },
      { status: "owned_by_other", phone: "1", owner_name: "Márcio", contact },
      { status: "has_open_opportunity", phone: "1", opportunity_id: "o", contact },
    ] as const) expect(describeInspection(i)).toMatchObject({ tone: "block", canSubmit: false });
    expect(describeInspection({ status: "owned_by_other", phone: "1", owner_name: "Márcio", contact }).text).toContain("Márcio");
  });
});

describe("describeStartResult", () => {
  it("avisa quando a mensagem não saiu", () => {
    expect(describeStartResult("failed")).toMatchObject({ ok: false });
    expect(describeStartResult("sent")).toEqual({ ok: true, text: "Negócio criado e mensagem enviada." });
    expect(describeStartResult("none")).toEqual({ ok: true, text: "Negócio criado." });
  });
});
