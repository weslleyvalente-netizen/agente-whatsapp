import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
const m = vi.hoisted(() => ({
  role: { value: "agent" }, getOrganizationById: vi.fn(), listAttentionCandidates: vi.fn(), listSalesReps: vi.fn(), listUnownedStalledCandidates: vi.fn(),
}));
vi.mock("@aula-agente/database", () => ({ ...m, getAdminClient: () => ({}) }));
vi.mock("../../middleware/auth.js", () => ({ authMiddleware: async (req: any) => { req.user = { id: "marina-user", memberships: [{ organization_id: "org-1", role: m.role.value }] }; } }));
import routes from "./index.js";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const row = (id: string, owner: string | null, over: Record<string, unknown> = {}) => ({
  kind: "awaiting", conversation_id: id, contact_id: `p-${id}`, contact_name: null, contact_phone: "5511", owner_user_id: owner,
  is_human_takeover: false, waiting_since: ago(90), last_contact_at: ago(90), had_human_reply: true, unanswered_contents: ["qual o valor da entrada?"], ...over,
});
async function get() { const app = Fastify(); await app.register(routes); const r = await app.inject({ method: "GET", url: "/organizations/org-1/dashboard/needs-reply" }); await app.close(); return r; }
beforeEach(() => {
  vi.clearAllMocks(); m.role.value = "agent";
  m.getOrganizationById.mockResolvedValue({ settings: { lead_distribution_enabled: true, needs_reply_queue_enabled: true, needs_reply_queue_user_ids: ["marina-user", "marcio-user"] } });
  m.listSalesReps.mockResolvedValue([{ user_id: "marina-user", display_name: "Marina" }, { user_id: "marcio-user", display_name: "Márcio" }]);
  m.listAttentionCandidates.mockResolvedValue([row("minha", "marina-user"), row("do-marcio", "marcio-user"), row("sem-dono", null, { is_human_takeover: true })]);
});
describe("dashboard/needs-reply", () => {
  it("piloto: usuário FORA da lista recebe enabled=false mesmo chamando o endpoint direto, sem consultar a fila nem os vendedores", async () => {
    m.getOrganizationById.mockResolvedValue({ settings: { needs_reply_queue_enabled: true, needs_reply_queue_user_ids: ["marcio-user"] } });
    const r = await get(); expect(r.json()).toEqual({ enabled: false });
    expect(m.listAttentionCandidates).not.toHaveBeenCalled(); expect(m.listSalesReps).not.toHaveBeenCalled();
  });
  it("piloto: gestor fora da lista também recebe enabled=false (a lista vale para todos os papéis)", async () => {
    m.role.value = "owner"; m.getOrganizationById.mockResolvedValue({ settings: { needs_reply_queue_enabled: true, needs_reply_queue_user_ids: ["marcio-user"] } });
    expect((await get()).json()).toEqual({ enabled: false }); expect(m.listAttentionCandidates).not.toHaveBeenCalled();
  });
  it("flag ligada sem lista (ou lista vazia): ninguém recebe", async () => {
    for (const ids of [undefined, []]) {
      m.getOrganizationById.mockResolvedValue({ settings: { needs_reply_queue_enabled: true, needs_reply_queue_user_ids: ids } });
      expect((await get()).json()).toEqual({ enabled: false });
    }
    expect(m.listAttentionCandidates).not.toHaveBeenCalled();
  });
  it("lista sem a flag da organização: desligado", async () => {
    m.getOrganizationById.mockResolvedValue({ settings: { needs_reply_queue_user_ids: ["marina-user"] } });
    expect((await get()).json()).toEqual({ enabled: false });
  });
  it("lista cortada pelo banco: truncated=true; completa: false", async () => {
    m.listAttentionCandidates.mockResolvedValue([row("a", "marina-user", { kind_total: 3 }), row("b", "marina-user", { kind_total: 3 })]);
    expect((await get()).json().truncated).toBe(true);
    m.listAttentionCandidates.mockResolvedValue([row("a", "marina-user", { kind_total: 2 }), row("b", "marina-user", { kind_total: 2 })]);
    expect((await get()).json().truncated).toBe(false);
  });
  it("flag desligada (ausente): não consulta nada e devolve enabled=false", async () => {
    m.getOrganizationById.mockResolvedValue({ settings: { lead_distribution_enabled: true } });
    const r = await get(); expect(r.json()).toEqual({ enabled: false }); expect(m.listAttentionCandidates).not.toHaveBeenCalled();
  });
  it("flag com valor diferente de true também fica desligada", async () => {
    m.getOrganizationById.mockResolvedValue({ settings: { needs_reply_queue_enabled: "true", needs_reply_queue_user_ids: ["marina-user"] } });
    expect((await get()).json()).toEqual({ enabled: false });
  });
  it("vendedor só vê a própria fila; não recebe sem dono nem nomes de outros", async () => {
    const j = (await get()).json();
    expect(j.enabled).toBe(true);
    expect(j.awaiting.items.map((i: any) => i.conversationId)).toEqual(["minha"]);
    expect(j.unowned).toBeNull(); expect(j.ownerNames).toEqual({});
  });
  it("gestor vê todos os vendedores e os sem dono em separado, com nomes", async () => {
    m.role.value = "admin";
    const j = (await get()).json();
    expect(j.awaiting.items.map((i: any) => i.conversationId).sort()).toEqual(["do-marcio", "minha"]);
    expect(j.unowned.awaiting.items.map((i: any) => i.conversationId)).toEqual(["sem-dono"]);
    expect(j.ownerNames).toEqual({ "marina-user": "Marina", "marcio-user": "Márcio" });
  });
  it("quem não é da organização recebe 403", async () => {
    m.role.value = "agent";
    const app = Fastify(); await app.register(routes);
    // outra organização
    const r = await app.inject({ method: "GET", url: "/organizations/outra/dashboard/needs-reply" }); await app.close();
    expect(r.statusCode).toBe(403);
  });
  it("o endpoint não escreve nada (somente leitura)", async () => {
    await get(); expect(m.listAttentionCandidates).toHaveBeenCalledTimes(1);
    expect(Object.keys(m).filter((k) => /^(update|insert|create|set|assign)/i.test(k))).toEqual([]);
  });
  it("vendedor pede ao banco só o que é dele (p_owner = usuário); gestor pede tudo (null)", async () => {
    await get(); expect(m.listAttentionCandidates.mock.calls[0].slice(3)).toEqual([500, "marina-user"]);
    m.role.value = "admin"; await get(); expect(m.listAttentionCandidates.mock.calls[1].slice(3)).toEqual([500, null]);
  });
  it("casos de mais de 7 dias vão para 'older' sem sumir do total", async () => {
    m.listAttentionCandidates.mockResolvedValue([row("novo", "marina-user"), row("velho", "marina-user", { waiting_since: ago(10 * 24 * 60) })]);
    const j = (await get()).json();
    expect(j.awaiting.items.map((i: any) => i.conversationId)).toEqual(["novo"]); expect(j.awaiting.total).toBe(1);
    expect(j.awaiting.older.items.map((i: any) => i.conversationId)).toEqual(["velho"]); expect(j.awaiting.older.total).toBe(1);
  });
});

describe("dashboard/needs-reply: 'Sem retorno do cliente' (negócio sem dono)", () => {
  const stalled = (id: string, contact: string, minutes: number, role = "agent") => ({ conversation_id: id, contact_id: contact, contact_name: "Andrey", contact_phone: "5511", last_message_role: role, last_message_at: ago(minutes) });
  const withFlag = (extra: Record<string, unknown> = {}) => m.getOrganizationById.mockResolvedValue({ settings: { lead_distribution_enabled: true, needs_reply_queue_enabled: true, needs_reply_queue_user_ids: ["marina-user"], unowned_stalled_queue_enabled: true, ...extra } });
  beforeEach(() => { m.role.value = "owner"; m.listUnownedStalledCandidates.mockResolvedValue([stalled("andrey", "p-andrey", 180)]); });

  it("flag desligada (ausente): não consulta e não devolve a lista", async () => {
    m.getOrganizationById.mockResolvedValue({ settings: { lead_distribution_enabled: true, needs_reply_queue_enabled: true, needs_reply_queue_user_ids: ["marina-user"] } });
    const j = (await get()).json(); expect(m.listUnownedStalledCandidates).not.toHaveBeenCalled(); expect(j.unownedStalled ?? null).toBeNull();
  });
  it("gestor com a flag: vê o negócio sem dono parado há 3 h", async () => {
    withFlag(); const j = (await get()).json();
    expect(j.unownedStalled.items.map((i: any) => [i.conversationId, i.waitingMinutes >= 180])).toEqual([["andrey", true]]);
  });
  it("vendedor nunca recebe a lista, nem consulta o banco para ela", async () => {
    m.role.value = "agent"; withFlag(); const j = (await get()).json();
    expect(m.listUnownedStalledCandidates).not.toHaveBeenCalled(); expect(j.unownedStalled ?? null).toBeNull();
  });
  it("respeita o tempo configurado (padrão 2 h; 4 h deixa de fora quem espera 3 h)", async () => {
    withFlag({ unowned_stalled_queue_minutes: 240 }); expect((await get()).json().unownedStalled.total).toBe(0);
  });
  it("cliente que já está em 'Sem dono' (aguardando resposta) não repete", async () => {
    withFlag(); m.listAttentionCandidates.mockResolvedValue([row("c-andrey", null, { contact_id: "p-andrey", is_human_takeover: true })]);
    expect((await get()).json().unownedStalled.total).toBe(0);
  });
  it("falha ao montar a lista não derruba o resto da fila", async () => {
    withFlag(); m.listUnownedStalledCandidates.mockRejectedValue(new Error("db"));
    const r = await get(); const j = r.json(); expect(r.statusCode).toBe(200); expect(j.enabled).toBe(true); expect(j.awaiting.items.length).toBeGreaterThan(0); expect(j.unownedStalled).toBeNull();
  });
  it("é somente leitura: nenhuma gravação", async () => {
    withFlag(); await get(); expect(Object.keys(m).filter((k) => /^(create|update|insert|delete|set|assign)/i.test(k))).toEqual([]);
  });
});
