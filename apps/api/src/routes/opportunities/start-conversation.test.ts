import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const m = vi.hoisted(() => ({ role: "agent", member: true, start: vi.fn(), inspect: vi.fn() }));
vi.mock("@aula-agente/database", () => ({
  getAdminClient: () => ({}), getAgentsByOrganization: vi.fn(), getInstancesByOrganization: vi.fn(), getConversationById: vi.fn(),
  updateConversation: vi.fn(), createOpportunity: vi.fn(), addOpportunityEvent: vi.fn(), listSalesReps: vi.fn(),
}));
vi.mock("@aula-agente/agent-runtime", () => ({ targetFromInstance: vi.fn(), uazapiCheckNumbers: vi.fn() }));
vi.mock("../../lib/lead-access.js", () => ({ canAssignLead: vi.fn() }));
vi.mock("../../services/conversation.service.js", () => ({ ensureConversation: vi.fn() }));
vi.mock("../../services/message-send.service.js", () => ({ sendPanelMessage: vi.fn() }));
vi.mock("../../services/start-opportunity.service.js", async (orig) => ({
  ...(await orig<typeof import("../../services/start-opportunity.service.js")>()), startOpportunity: m.start, inspectNumber: m.inspect,
}));
vi.mock("../../middleware/auth.js", () => ({
  authMiddleware: async (req: any) => { req.user = { id: "user-1", memberships: m.member ? [{ organization_id: "org-1", role: m.role }] : [] }; },
}));
import routes from "./start-conversation.js";

const body = { phone: "(62) 99650-4613", operation: "consortium", stage: "interest_received", owner_id: "6f1b8c5e-1c1b-4b0e-9d2a-3a5b6c7d8e90", next_action: "Ligar", next_action_due_date: "2026-12-10", first_message: "Oi!" };
async function call(url: string, payload: unknown) {
  const app = Fastify(); await app.register(routes);
  const r = await app.inject({ method: "POST", url: `/organizations/org-1/opportunities/${url}`, payload: payload as object }); await app.close(); return r;
}
beforeEach(() => { vi.clearAllMocks(); m.role = "agent"; m.member = true; });

describe("POST /opportunities/start", () => {
  it("corpo inválido: 400 e nada é executado", async () => {
    expect((await call("start", { ...body, phone: "1" })).statusCode).toBe(400);
    expect(m.start).not.toHaveBeenCalled();
  });
  it("quem não é da organização: 403", async () => {
    m.member = false;
    expect((await call("start", body)).statusCode).toBe(403);
  });
  it("criado: 201 com negócio, conversa e situação da mensagem; repassa se é gestor", async () => {
    m.start.mockResolvedValue({ status: "created", opportunity: { id: "o1" }, conversation_id: "c1", contact: { id: "k1" }, message: "failed", message_error: "UAZAPI fora" });
    m.role = "admin";
    const r = await call("start", body);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ opportunity: { id: "o1" }, conversation_id: "c1", message: "failed", message_error: "UAZAPI fora" });
    expect(m.start.mock.calls[0][1]).toEqual({ userId: "user-1", isManager: true });
    expect(m.start.mock.calls[0][2]).toMatchObject({ phone: "(62) 99650-4613", first_message: "Oi!" });
  });
  it.each([
    [{ status: "not_on_whatsapp" }, 422, /não está no WhatsApp/],
    [{ status: "invalid_number" }, 400, /Número inválido/],
    [{ status: "owner_not_allowed" }, 403, /gestor/],
    [{ status: "owned_by_other", owner_name: "Márcio" }, 409, /Márcio/],
    [{ status: "has_open_opportunity", opportunity_id: "o9" }, 409, /negócio aberto/],
  ])("%j: status HTTP e texto para o vendedor", async (result, code, text) => {
    m.start.mockResolvedValue(result);
    const r = await call("start", body);
    expect(r.statusCode).toBe(code);
    expect(r.json().error).toMatch(text);
  });
});

describe("POST /opportunities/check-number", () => {
  it("devolve a inspeção do número", async () => {
    m.inspect.mockResolvedValue({ status: "ok", phone: "556296504613", verified: true, contact: null });
    const r = await call("check-number", { phone: "62996504613" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: "ok", verified: true });
    expect(m.inspect.mock.calls[0][1]).toEqual({ userId: "user-1", isManager: false });
  });
  it("sem telefone: 400", async () => {
    expect((await call("check-number", {})).statusCode).toBe(400);
  });
});
