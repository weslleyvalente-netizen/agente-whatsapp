import { describe, expect, it } from "vitest";
import {
  isLiberaCredTableOutdated,
  isLiberaCredTableExpired,
  isRealISODate,
  liberaCredTableValidUntil,
  liberaCredUploadDate,
  liberaCredValidityCheck,
  resolveLiberaCredCadenceStage,
} from "./libera-cred-resumption-helpers.js";

describe("isLiberaCredTableOutdated", () => {
  it("is outdated when no table was found and no document date exists", () => {
    expect(isLiberaCredTableOutdated(null, null, "2026-09-28", 30)).toBe(true);
  });

  it("uses the date extracted from the table text when present", () => {
    expect(isLiberaCredTableOutdated("2026-09-20", "2026-01-01", "2026-09-28", 30)).toBe(false);
    expect(isLiberaCredTableOutdated("2026-06-01", "2026-09-27", "2026-09-28", 30)).toBe(true);
  });

  it("falls back to the source document's updated_at when the text has no explicit date", () => {
    expect(isLiberaCredTableOutdated(null, "2026-09-20", "2026-09-28", 30)).toBe(false);
    expect(isLiberaCredTableOutdated(null, "2026-01-01", "2026-09-28", 30)).toBe(true);
  });

  it("is not outdated exactly at the age cap", () => {
    expect(isLiberaCredTableOutdated("2026-08-29", null, "2026-09-28", 30)).toBe(false);
  });
});

// Mirrors decideFollowupStage's pattern (task-helpers.ts): the caller derives
// escalateAlreadySent/suggestLostAlreadyLogged from this opportunity's own
// task_events (same idempotency principle as stage1AlreadySent there) so a
// 15-minute re-tick never re-fires a step that already happened.
describe("resolveLiberaCredCadenceStage", () => {
  it("does nothing before day 2 with no task open yet", () => {
    expect(
      resolveLiberaCredCadenceStage({
        daysStalled: 1,
        hasOpenResumptionTask: false,
        escalateAlreadySent: false,
        suggestLostAlreadyLogged: false,
      })
    ).toBe("none");
  });

  it("creates a task at day 2 when none is open yet", () => {
    expect(
      resolveLiberaCredCadenceStage({
        daysStalled: 2,
        hasOpenResumptionTask: false,
        escalateAlreadySent: false,
        suggestLostAlreadyLogged: false,
      })
    ).toBe("create");
  });

  it("does nothing between day 2 and day 7 once a task is already open", () => {
    expect(
      resolveLiberaCredCadenceStage({
        daysStalled: 5,
        hasOpenResumptionTask: true,
        escalateAlreadySent: false,
        suggestLostAlreadyLogged: false,
      })
    ).toBe("none");
  });

  it("escalates at day 7 if a task is already open and hasn't escalated yet", () => {
    expect(
      resolveLiberaCredCadenceStage({
        daysStalled: 7,
        hasOpenResumptionTask: true,
        escalateAlreadySent: false,
        suggestLostAlreadyLogged: false,
      })
    ).toBe("escalate");
  });

  it("does not re-escalate once already sent", () => {
    expect(
      resolveLiberaCredCadenceStage({
        daysStalled: 7.3,
        hasOpenResumptionTask: true,
        escalateAlreadySent: true,
        suggestLostAlreadyLogged: false,
      })
    ).toBe("suggest_lost");
  });

  it("still creates (not escalates) past day 7 if no task exists yet", () => {
    expect(
      resolveLiberaCredCadenceStage({
        daysStalled: 9,
        hasOpenResumptionTask: false,
        escalateAlreadySent: false,
        suggestLostAlreadyLogged: false,
      })
    ).toBe("create");
  });

  it("suggests marking as lost once escalated and past day 7, but only once", () => {
    expect(
      resolveLiberaCredCadenceStage({
        daysStalled: 8,
        hasOpenResumptionTask: true,
        escalateAlreadySent: true,
        suggestLostAlreadyLogged: false,
      })
    ).toBe("suggest_lost");
    expect(
      resolveLiberaCredCadenceStage({
        daysStalled: 15,
        hasOpenResumptionTask: true,
        escalateAlreadySent: true,
        suggestLostAlreadyLogged: true,
      })
    ).toBe("none");
  });
});

describe("isLiberaCredTableExpired (validade conta do envio da tabela ao CRM)", () => {
  // created_at em UTC; o dia do envio é o de Brasília.
  const t = (vigente_em: string | null, created_at: string | null) => ({ vigente_em, created_at });

  it("tabela com vigência de 23/09 enviada em 03/12: vale 30 dias a partir do envio", () => {
    const enviada = t("2026-09-23", "2026-12-03T15:00:00Z");
    expect(isLiberaCredTableExpired(enviada, "2026-12-03", 30)).toBe(false);
    expect(isLiberaCredTableExpired(enviada, "2027-01-02", 30)).toBe(false);
    expect(isLiberaCredTableExpired(enviada, "2027-01-03", 30)).toBe(true);
  });
  it("publicar depois não renova: conta do envio, não da publicação", () => {
    // Enviada em 01/11, publicada (ou republicada) em 02/12: em 03/12 já passou de 30 dias do envio.
    expect(isLiberaCredTableExpired(t("2026-10-30", "2026-11-01T12:00:00Z"), "2026-12-03", 30)).toBe(true);
  });
  it("o dia do envio é o de Brasília: 03/12 às 01:30 UTC ainda é 02/12", () => {
    expect(liberaCredUploadDate("2026-12-03T01:30:00Z")).toBe("2026-12-02");
    expect(isLiberaCredTableExpired(t("2026-09-23", "2026-12-03T01:30:00Z"), "2027-01-01", 30)).toBe(false);
    expect(isLiberaCredTableExpired(t("2026-09-23", "2026-12-03T01:30:00Z"), "2027-01-02", 30)).toBe(true);
  });
  it("sem vigência, vigência inválida ou data de envio inválida: não vale", () => {
    expect(isLiberaCredTableExpired(t(null, "2026-12-03T15:00:00Z"), "2026-12-03", 30)).toBe(true);
    expect(isLiberaCredTableExpired(t("23/09/2026", "2026-12-03T15:00:00Z"), "2026-12-03", 30)).toBe(true);
    expect(isLiberaCredTableExpired(t("2026-02-31", "2026-12-03T15:00:00Z"), "2026-12-03", 30)).toBe(true);
    expect(isLiberaCredTableExpired(t("2026-09-23", null), "2026-12-03", 30)).toBe(true);
    expect(isLiberaCredTableExpired(t("2026-09-23", "não é data"), "2026-12-03", 30)).toBe(true);
  });
  it("vigência no futuro ainda não vale (ex.: 2027 lido errado do PDF)", () => {
    expect(isLiberaCredTableExpired(t("2027-12-01", "2026-12-03T15:00:00Z"), "2026-12-03", 30)).toBe(true);
    expect(isLiberaCredTableExpired(t("2026-12-04", "2026-12-03T15:00:00Z"), "2026-12-03", 30)).toBe(true);
    expect(isLiberaCredTableExpired(t("2026-12-03", "2026-12-03T15:00:00Z"), "2026-12-03", 30)).toBe(false);
    expect(isRealISODate("2026-02-31")).toBe(false);
    expect(isRealISODate("2026-02-28")).toBe(true);
  });
  it("liberaCredTableValidUntil soma o limite ao dia do envio", () => {
    expect(liberaCredTableValidUntil("2026-12-03", 30)).toBe("2027-01-02");
    expect(liberaCredTableValidUntil("2026-12-20", 30)).toBe("2027-01-19");
  });
});

describe("liberaCredValidityCheck (confirmação do gestor antes de publicar)", () => {
  const P = "Libera Cred Yamaha 0 km";
  const draft = (vig: string | null, createdAt = "2026-12-03T14:00:00Z") => ({ id: "novo", programa: P, vigente_em: vig, created_at: createdAt });

  it("tabela de 23/09 enviada em 03/12: exige confirmação e mostra as três datas", () => {
    const c = liberaCredValidityCheck(draft("2026-09-23"), [], 30);
    expect(c).toMatchObject({ vigente_em: "2026-09-23", enviada_em: "2026-12-03", vale_ate: "2027-01-02" });
    expect(c.motivos.map((m) => m.id)).toEqual(["vigencia-antiga"]);
    expect(c.motivos[0]!.message).toBe("A vigência do documento (23/09/2026) tem mais de 30 dias na data do envio (03/12/2026).");
  });

  it("vigência com até 30 dias no envio e sem tabela anterior: não exige confirmação", () => {
    expect(liberaCredValidityCheck(draft("2026-11-03"), [], 30).motivos).toEqual([]);
    expect(liberaCredValidityCheck(draft("2026-11-02"), [], 30).motivos.map((m) => m.id)).toEqual(["vigencia-antiga"]);
  });

  it("reenvio do mesmo documento (mesmo programa e vigência já publicada ou arquivada): exige confirmação", () => {
    const antiga = { id: "a", programa: P, status: "archived", vigente_em: "2026-11-20", created_at: "2026-11-21T13:00:00Z" };
    const c = liberaCredValidityCheck(draft("2026-11-20"), [antiga], 30);
    expect(c.motivos.map((m) => m.id)).toEqual(["reenvio"]);
    expect(c.motivos[0]!.message).toContain("enviada em 21/11/2026");
    expect(c.motivos[0]!.message).toContain("nova contagem de 30 dias a partir de 03/12/2026");
    expect(liberaCredValidityCheck(draft("2026-11-20"), [{ ...antiga, status: "published" }], 30).motivos.map((m) => m.id)).toEqual(["reenvio"]);
  });

  it("PDF antigo reenviado: os dois motivos", () => {
    const antiga = { id: "a", programa: P, status: "published", vigente_em: "2026-09-23", created_at: "2026-12-01T13:00:00Z" };
    expect(liberaCredValidityCheck(draft("2026-09-23"), [antiga], 30).motivos.map((m) => m.id)).toEqual(["vigencia-antiga", "reenvio"]);
  });

  it("não conta como reenvio: rascunho, outro programa, outra vigência ou a própria tabela", () => {
    const others = [
      { id: "r", programa: P, status: "draft", vigente_em: "2026-11-20", created_at: "2026-11-21T13:00:00Z" },
      { id: "o", programa: "Outro", status: "published", vigente_em: "2026-11-20", created_at: "2026-11-21T13:00:00Z" },
      { id: "v", programa: P, status: "published", vigente_em: "2026-11-01", created_at: "2026-11-02T13:00:00Z" },
      { id: "novo", programa: P, status: "published", vigente_em: "2026-11-20", created_at: "2026-12-03T14:00:00Z" },
    ];
    expect(liberaCredValidityCheck(draft("2026-11-20"), others, 30).motivos).toEqual([]);
  });

  it("dia do envio em horário de Brasília (02/12 às 23:30 BRT = 03/12 02:30 UTC)", () => {
    const c = liberaCredValidityCheck(draft("2026-11-02", "2026-12-03T02:30:00Z"), [], 30);
    expect(c.enviada_em).toBe("2026-12-02");
    expect(c.motivos).toEqual([]);
  });

  it("sem vigência válida: nenhuma confirmação (a tabela nem vale)", () => {
    expect(liberaCredValidityCheck(draft(null), [], 30).motivos).toEqual([]);
    expect(liberaCredValidityCheck(draft("2026-02-31"), [], 30).motivos).toEqual([]);
  });
});
