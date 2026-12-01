import { describe, expect, it } from "vitest";
import { listUnownedStalledCandidates } from "./attention-queue.js";

// Cliente falso mínimo: cada `from(tabela)` devolve um builder encadeável que resolve com as linhas da tabela e registra os filtros.
function fake(tables: Record<string, unknown[]>, calls: string[][] = []) {
  return {
    from(table: string) {
      const log: string[] = [table]; calls.push(log);
      const b: any = new Proxy({}, { get: (_t, prop: string) => {
        if (prop === "then") return (res: (v: unknown) => void) => res({ data: tables[table] ?? [], error: null });
        return (...args: unknown[]) => { log.push(`${prop}:${args.map((a) => JSON.stringify(a)).join(",")}`); return b; };
      } });
      return b;
    },
  } as never;
}
const NOW = "2026-12-01T15:00:00Z";

describe("listUnownedStalledCandidates", () => {
  it("filtra só negócios abertos sem dono em etapa inicial, da organização", async () => {
    const calls: string[][] = [];
    await listUnownedStalledCandidates(fake({ opportunities: [] }, calls), "org1", NOW);
    const f = calls[0]!.join("|");
    expect(f).toContain('eq:"organization_id","org1"'); expect(f).toContain('eq:"status","open"'); expect(f).toContain('is:"owner_id",null'); expect(f).toContain("interest_received");
  });
  it("sem negócio qualificado não consulta conversas nem mensagens", async () => {
    const calls: string[][] = [];
    expect(await listUnownedStalledCandidates(fake({ opportunities: [] }, calls), "org1", NOW)).toEqual([]);
    expect(calls.map((c) => c[0])).toEqual(["opportunities"]);
  });
  it("negócio congelado fica de fora; os demais trazem nome, telefone e a última mensagem", async () => {
    const client = fake({
      opportunities: [
        { contact_id: "p1", frozen_until: null, wa_contacts: { name: "Andrey", phone: "5511" } },
        { contact_id: "p2", frozen_until: "2026-12-10T00:00:00Z", wa_contacts: { name: "Congelado", phone: "5522" } },
        { contact_id: "p3", frozen_until: "2026-11-01T00:00:00Z", wa_contacts: [{ name: "Descongelado", phone: "5533" }] },
      ],
      conversations: [{ id: "c1", contact_id: "p1" }, { id: "c3", contact_id: "p3" }],
      messages: [{ role: "agent", created_at: "2026-12-01T11:00:00Z" }],
    });
    const out = await listUnownedStalledCandidates(client, "org1", NOW);
    expect(out.map((c) => [c.conversation_id, c.contact_name, c.last_message_role, c.last_message_at])).toEqual([
      ["c1", "Andrey", "agent", "2026-12-01T11:00:00Z"], ["c3", "Descongelado", "agent", "2026-12-01T11:00:00Z"],
    ]);
  });
  it("conversa sem mensagem volta com papel e horário nulos (a regra descarta)", async () => {
    const out = await listUnownedStalledCandidates(fake({ opportunities: [{ contact_id: "p1", frozen_until: null, wa_contacts: { name: "X", phone: "1" } }], conversations: [{ id: "c1", contact_id: "p1" }], messages: [] }), "org1", NOW);
    expect(out[0]).toMatchObject({ last_message_role: null, last_message_at: null });
  });
});
