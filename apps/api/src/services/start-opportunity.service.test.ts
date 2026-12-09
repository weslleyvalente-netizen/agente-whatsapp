import { describe, expect, it, vi } from "vitest";
import { inspectNumber, phoneFromJid, startOpportunity, type StartDeps, type StartInput } from "./start-opportunity.service.js";

const ME = "user-marina";
const OTHER = "user-marcio";
const seller = { userId: ME, isManager: false };
const manager = { userId: "user-gestor", isManager: true };
const contact = { id: "c1", name: "Alan", phone: "556296504613" };

function deps(over: Partial<StartDeps> = {}): StartDeps & { calls: string[] } {
  const calls: string[] = [];
  const d: StartDeps = {
    checkWhatsapp: vi.fn(async (c: string[]) => { calls.push(`check:${c.join(",")}`); return { kind: "verified", phone: "556296504613" } as const; }),
    findContact: vi.fn(async () => null),
    findOpenConversation: vi.fn(async () => null),
    findOpenOpportunity: vi.fn(async () => null),
    ownerName: vi.fn(async (id: string) => (id === OTHER ? "Márcio" : null)),
    canAssign: vi.fn(async () => true),
    ensureConversation: vi.fn(async (phone: string, name: string | null) => { calls.push(`ensure:${phone}:${name}`); return { conversation: { id: "conv1", assigned_to: null }, contact: { ...contact, phone } }; }),
    claimConversation: vi.fn(async (c: string, o: string) => { calls.push(`claim:${c}:${o}`); }),
    createOpportunity: vi.fn(async () => { calls.push("opp"); return { id: "opp1" }; }),
    sendFirstMessage: vi.fn(async (_c: string, t: string) => { calls.push(`send:${t}`); }),
    ...over,
  };
  return Object.assign(d, { calls });
}
const input = (extra: Partial<StartInput> = {}): StartInput => ({ phone: "(62) 99650-4613", owner_id: ME, operation: "consortium", stage: "interest_received", ...extra });

describe("phoneFromJid", () => {
  it("aceita JID de número e rejeita LID, grupo e vazio", () => {
    expect(phoneFromJid("556296504613@s.whatsapp.net")).toBe("556296504613");
    expect(phoneFromJid("123@lid")).toBeNull();
    expect(phoneFromJid("1203@g.us")).toBeNull();
    expect(phoneFromJid(null)).toBeNull();
  });
});

describe("inspectNumber", () => {
  it("número inválido: nem consulta a UAZAPI", async () => {
    const d = deps();
    expect(await inspectNumber(d, seller, "12")).toEqual({ status: "invalid_number" });
    expect(d.checkWhatsapp).not.toHaveBeenCalled();
  });
  it("manda as duas formas (com e sem o 9) e usa o número que o WhatsApp confirmou", async () => {
    const d = deps();
    const r = await inspectNumber(d, seller, "(62) 99650-4613");
    expect(d.calls[0]).toBe("check:5562996504613,556296504613");
    expect(r).toEqual({ status: "ok", phone: "556296504613", verified: true, contact: null });
    expect(d.findContact).toHaveBeenCalledWith(["556296504613", "5562996504613"]);
  });
  it("fora do WhatsApp: bloqueia", async () => {
    expect(await inspectNumber(deps({ checkWhatsapp: async () => ({ kind: "absent" }) }), seller, "62996504613")).toEqual({ status: "not_on_whatsapp" });
  });
  it("UAZAPI sem resposta: segue sem verificar, preferindo o telefone do contato já cadastrado", async () => {
    const d = deps({ checkWhatsapp: async () => ({ kind: "unverified" }), findContact: async () => ({ ...contact, phone: "5562996504613" }) });
    expect(await inspectNumber(d, seller, "62 9650-4613")).toMatchObject({ status: "ok", verified: false, phone: "5562996504613" });
    const semContato = deps({ checkWhatsapp: async () => ({ kind: "unverified" }) });
    expect(await inspectNumber(semContato, seller, "62996504613")).toMatchObject({ status: "ok", verified: false, phone: "5562996504613" });
  });
  it("contato de outro vendedor (pela conversa ou pelo negócio): bloqueia vendedor e mostra o nome", async () => {
    const porConversa = deps({ findContact: async () => contact, findOpenConversation: async () => ({ id: "x", assigned_to: OTHER }) });
    expect(await inspectNumber(porConversa, seller, "62996504613")).toMatchObject({ status: "owned_by_other", owner_name: "Márcio" });
    const porNegocio = deps({ findContact: async () => contact, findOpenOpportunity: async () => ({ id: "o", owner_id: OTHER }) });
    expect(await inspectNumber(porNegocio, seller, "62996504613")).toMatchObject({ status: "owned_by_other", owner_name: "Márcio" });
  });
  it("gestor não é bloqueado por dono de outro vendedor, mas vê o negócio aberto", async () => {
    const d = deps({ findContact: async () => contact, findOpenOpportunity: async () => ({ id: "o", owner_id: OTHER }) });
    expect(await inspectNumber(d, manager, "62996504613")).toMatchObject({ status: "has_open_opportunity", opportunity_id: "o" });
  });
  it("contato meu ou sem dono, com negócio aberto: avisa e devolve o id; sem negócio: ok com o contato", async () => {
    const comNegocio = deps({ findContact: async () => contact, findOpenConversation: async () => ({ id: "x", assigned_to: ME }), findOpenOpportunity: async () => ({ id: "o", owner_id: null }) });
    expect(await inspectNumber(comNegocio, seller, "62996504613")).toMatchObject({ status: "has_open_opportunity", opportunity_id: "o" });
    const semNegocio = deps({ findContact: async () => contact, findOpenConversation: async () => ({ id: "x", assigned_to: null }) });
    expect(await inspectNumber(semNegocio, seller, "62996504613")).toMatchObject({ status: "ok", contact });
  });
});

describe("startOpportunity", () => {
  it("fluxo completo: conversa já no nome do responsável antes do negócio e da mensagem", async () => {
    const d = deps();
    const r = await startOpportunity(d, seller, input({ contact_name: " Alan ", first_message: " Oi, Alan! " }));
    expect(r).toMatchObject({ status: "created", conversation_id: "conv1", message: "sent", opportunity: { id: "opp1" } });
    expect(d.calls.filter((c) => !c.startsWith("check"))).toEqual(["ensure:556296504613:Alan", `claim:conv1:${ME}`, "opp", "send:Oi, Alan!"]);
  });
  it("sem mensagem: cria tudo e não envia", async () => {
    const d = deps();
    expect(await startOpportunity(d, seller, input({ first_message: "   " }))).toMatchObject({ status: "created", message: "none" });
    expect(d.sendFirstMessage).not.toHaveBeenCalled();
  });
  it("falha no envio: negócio e conversa ficam, resultado avisa", async () => {
    const d = deps({ sendFirstMessage: async () => { throw new Error("UAZAPI fora"); } });
    expect(await startOpportunity(d, seller, input({ first_message: "Oi" }))).toMatchObject({ status: "created", message: "failed", message_error: "UAZAPI fora" });
    expect(d.createOpportunity).toHaveBeenCalled();
  });
  it("fora do WhatsApp ou de outro vendedor: nada é criado", async () => {
    const fora = deps({ checkWhatsapp: async () => ({ kind: "absent" }) });
    expect((await startOpportunity(fora, seller, input())).status).toBe("not_on_whatsapp");
    expect(fora.ensureConversation).not.toHaveBeenCalled();
    const alheio = deps({ findContact: async () => contact, findOpenConversation: async () => ({ id: "x", assigned_to: OTHER }) });
    expect((await startOpportunity(alheio, seller, input())).status).toBe("owned_by_other");
    expect(alheio.createOpportunity).not.toHaveBeenCalled();
    expect(alheio.claimConversation).not.toHaveBeenCalled();
  });
  it("vendedor não pode escolher outro vendedor como responsável; gestor pode", async () => {
    const d = deps({ canAssign: async () => false });
    expect((await startOpportunity(d, seller, input({ owner_id: OTHER }))).status).toBe("owner_not_allowed");
    expect(d.ensureConversation).not.toHaveBeenCalled();
    const g = deps({ canAssign: async () => false });
    expect((await startOpportunity(g, manager, input({ owner_id: OTHER }))).status).toBe("created");
    expect(g.claimConversation).toHaveBeenCalledWith("conv1", OTHER);
  });
  it("cliente que volta e herdou outro vendedor ao criar a conversa: não toma o lead", async () => {
    const d = deps({ ensureConversation: async (phone) => ({ conversation: { id: "conv2", assigned_to: OTHER }, contact: { ...contact, phone } }) });
    expect(await startOpportunity(d, seller, input())).toMatchObject({ status: "owned_by_other", owner_name: "Márcio" });
    expect(d.claimConversation).not.toHaveBeenCalled();
    expect(d.createOpportunity).not.toHaveBeenCalled();
  });
});
