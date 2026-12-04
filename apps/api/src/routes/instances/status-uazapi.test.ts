import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

vi.mock("../../middleware/auth.js", () => ({ authMiddleware: async (req: any) => { req.user = { id: "u1", memberships: [{ organization_id: "org-1", role: "admin" }] }; } }));
const row = { id: "i1", organization_id: "org-1", instance_name: "w", instance_id: "w", status: "connected", phone_number: "1", provider: "uazapi", provider_token_encrypted: "tok" };
const updateInstance = vi.fn(async () => row);
vi.mock("@aula-agente/database", () => ({
  getAdminClient: () => ({}), getInstancesByOrganization: async () => [row], getInstanceById: async () => row,
  updateInstance: (...a: unknown[]) => updateInstance(...(a as [])), createInstance: async () => row, deleteInstance: async () => undefined,
}));
const evoStatus = vi.fn(async () => ({ instance: { state: "close" } }));
vi.mock("../../services/evolution.service.js", () => ({
  createInstance: async () => ({}), getInstanceStatus: () => evoStatus(), getInstanceQrCode: async () => ({}), deleteInstance: async () => undefined, logoutInstance: async () => undefined,
}));
const uStatus = vi.fn();
vi.mock("@aula-agente/agent-runtime", () => ({ decryptInstanceToken: (t: string) => t, uazapiStatus: (t: string) => uStatus(t) }));
import routes from "./index.js";

async function status() {
  const app = Fastify(); await app.register(routes); const r = await app.inject({ method: "GET", url: "/instances/i1/status" }); await app.close(); return r;
}

describe("estado da instância UAZAPI", () => {
  beforeEach(() => { updateInstance.mockClear(); evoStatus.mockClear(); uStatus.mockReset(); });
  it("pergunta à UAZAPI, nunca à Evolution, e mantém conectada sem regravar", async () => {
    uStatus.mockResolvedValue({ status: "connected" });
    const r = await status();
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).status).toBe("connected");
    expect(evoStatus).not.toHaveBeenCalled();
    expect(updateInstance).not.toHaveBeenCalled();
  });
  it("grava desconectada quando a UAZAPI diz que não está conectada", async () => {
    uStatus.mockResolvedValue({ status: "disconnected" });
    const r = await status();
    expect(JSON.parse(r.body).status).toBe("disconnected");
    expect(updateInstance).toHaveBeenCalledTimes(1);
  });
  it("falha de consulta à UAZAPI não é desconexão: devolve o gravado e não altera o banco", async () => {
    uStatus.mockRejectedValue(new Error("timeout"));
    const r = await status();
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).status).toBe("connected");
    expect(updateInstance).not.toHaveBeenCalled();
  });
});
