import { describe, expect, it } from "vitest";
import { buildUnownedStalledList, isUnownedStalledQueueEnabled, resolveUnownedStalledMinutes, type StalledCandidate } from "./unowned-stalled-queue.js";

const NOW = new Date("2026-12-01T15:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
let n = 0;
const mk = (over: Partial<StalledCandidate> = {}): StalledCandidate => ({
  conversation_id: `c${++n}`, contact_id: `p${n}`, contact_name: "Andrey", contact_phone: "5511", last_message_role: "agent", last_message_at: ago(180), ...over,
});
const ids = (c: StalledCandidate[], opts: Parameters<typeof buildUnownedStalledList>[1] = { now: NOW }) => buildUnownedStalledList(c, opts).items.map((i) => i.conversationId);

describe("Sem retorno do cliente (gestor)", () => {
  it("IA falou por último há 3 h (limite 2 h): entra", () => expect(ids([mk({ conversation_id: "andrey" })])).toEqual(["andrey"]));
  it("exatamente no limite entra; um minuto antes não", () => {
    expect(ids([mk({ conversation_id: "limite", last_message_at: ago(120) })])).toEqual(["limite"]);
    expect(ids([mk({ last_message_at: ago(119) })])).toEqual([]);
  });
  it("cliente falou por último: é da lista 'aguardando resposta', não desta", () => expect(ids([mk({ last_message_role: "contact" })])).toEqual([]));
  it("humano falou por último também entra (negócio sem dono parado)", () => expect(ids([mk({ conversation_id: "h", last_message_role: "human_agent" })])).toEqual(["h"]));
  it("mensagem de sistema, sem mensagem ou horário inválido: fora", () => {
    expect(ids([mk({ last_message_role: "system" }), mk({ last_message_role: null }), mk({ last_message_at: null }), mk({ last_message_at: "lixo" })])).toEqual([]);
  });
  it("cliente já listado em outra categoria não repete", () => expect(ids([mk({ already_listed: true })])).toEqual([]));
  it("mesmo cliente com duas conversas: fica a mais antiga, uma vez só", () => {
    expect(ids([mk({ conversation_id: "nova", contact_id: "x", last_message_at: ago(200) }), mk({ conversation_id: "velha", contact_id: "x", last_message_at: ago(900) })])).toEqual(["velha"]);
  });
  it("ordena do mais antigo para o mais recente e informa a espera", () => {
    const l = buildUnownedStalledList([mk({ conversation_id: "b", last_message_at: ago(300) }), mk({ conversation_id: "a", last_message_at: ago(1500) })], { now: NOW });
    expect(l.items.map((i) => [i.conversationId, i.waitingMinutes])).toEqual([["a", 1500], ["b", 300]]);
  });
  it("mais de 7 dias vai para a seção recolhível e o limite corta a lista", () => {
    const l = buildUnownedStalledList([mk({ conversation_id: "antigo", last_message_at: ago(8 * 24 * 60) }), mk(), mk(), mk()], { now: NOW, limit: 2 });
    expect(l.older.items.map((i) => i.conversationId)).toEqual(["antigo"]); expect(l.items).toHaveLength(2); expect(l.total).toBe(3);
  });
  it("limite configurável", () => expect(ids([mk({ last_message_at: ago(61) })], { now: NOW, minMinutes: 60 })).toHaveLength(1));
});

describe("configuração", () => {
  it("só liga com true explícito", () => {
    expect(isUnownedStalledQueueEnabled({ unowned_stalled_queue_enabled: true })).toBe(true);
    for (const v of [undefined, false, "true", 1, null]) expect(isUnownedStalledQueueEnabled({ unowned_stalled_queue_enabled: v })).toBe(false);
    expect(isUnownedStalledQueueEnabled(null)).toBe(false);
  });
  it("minutos: padrão 120; fora de 30–1440 é limitado; lixo volta ao padrão", () => {
    expect(resolveUnownedStalledMinutes({})).toBe(120); expect(resolveUnownedStalledMinutes({ unowned_stalled_queue_minutes: 10 })).toBe(30);
    expect(resolveUnownedStalledMinutes({ unowned_stalled_queue_minutes: 99999 })).toBe(1440); expect(resolveUnownedStalledMinutes({ unowned_stalled_queue_minutes: "x" })).toBe(120);
    expect(resolveUnownedStalledMinutes({ unowned_stalled_queue_minutes: 90 })).toBe(90);
  });
});
