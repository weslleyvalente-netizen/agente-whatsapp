import type { AttentionCandidate, StalledCandidate } from "@aula-agente/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * "Precisam de resposta" (somente leitura): chama public.attention_queue_candidates, que lê só conversas recentes e usa os
 * índices de messages (nunca varre a tabela). `sinceISO` limita a janela (ex.: 30 dias); `limit` limita cada lista; `ownerUserId` (vendedor) restringe ao que é dele já no banco (null = gestor, tudo).
 */
export async function listAttentionCandidates(
  client: SupabaseClient,
  organizationId: string,
  sinceISO: string,
  limit = 200,
  ownerUserId: string | null = null,
): Promise<AttentionCandidate[]> {
  const { data, error } = await client.rpc("attention_queue_candidates", { p_org: organizationId, p_since: sinceISO, p_limit: limit, p_owner: ownerUserId });
  if (error) throw error;
  return (data ?? []) as AttentionCandidate[];
}

const STALLED_STAGES = ["interest_received", "qualification"];
const STALLED_OPPORTUNITY_CAP = 150;

/**
 * "Sem retorno do cliente" (somente leitura): negócios ABERTOS sem dono (etapas iniciais, não congelados) e, para cada conversa do cliente,
 * o papel e o horário da última mensagem. Nunca varre `messages`: 1 leitura (limit 1) por conversa pelo índice (conversation_id, created_at),
 * no máximo STALLED_OPPORTUNITY_CAP negócios (mais antigos primeiro), em lotes de 10. Quem decide o que entra na lista é a regra pura
 * (packages/shared/src/unowned-stalled-queue.ts).
 */
export async function listUnownedStalledCandidates(client: SupabaseClient, organizationId: string, nowISO: string): Promise<StalledCandidate[]> {
  const { data: opps, error } = await client.from("opportunities")
    .select("contact_id, frozen_until, wa_contacts(name, phone)")
    .eq("organization_id", organizationId).eq("status", "open").is("owner_id", null).in("stage", STALLED_STAGES)
    .order("created_at", { ascending: true }).limit(STALLED_OPPORTUNITY_CAP);
  if (error) throw error;
  const contacts = new Map<string, { name: string | null; phone: string | null }>();
  for (const o of (opps ?? []) as unknown as { contact_id: string; frozen_until: string | null; wa_contacts: { name: string | null; phone: string | null } | { name: string | null; phone: string | null }[] | null }[]) {
    if (o.frozen_until && o.frozen_until > nowISO) continue; // congelado: não é abandono
    const w = Array.isArray(o.wa_contacts) ? o.wa_contacts[0] : o.wa_contacts;
    contacts.set(o.contact_id, { name: w?.name ?? null, phone: w?.phone ?? null });
  }
  if (contacts.size === 0) return [];
  const { data: convs, error: convErr } = await client.from("conversations").select("id, contact_id")
    .eq("organization_id", organizationId).in("contact_id", [...contacts.keys()]);
  if (convErr) throw convErr;
  const rows = (convs ?? []) as { id: string; contact_id: string }[];
  const out: StalledCandidate[] = [];
  for (let i = 0; i < rows.length; i += 10) {
    const batch = await Promise.all(rows.slice(i, i + 10).map(async (c) => {
      const { data, error: msgErr } = await client.from("messages").select("role, created_at").eq("conversation_id", c.id).order("created_at", { ascending: false }).limit(1);
      if (msgErr) throw msgErr;
      const last = (data ?? [])[0] as { role: string; created_at: string } | undefined;
      const w = contacts.get(c.contact_id)!;
      return { conversation_id: c.id, contact_id: c.contact_id, contact_name: w.name, contact_phone: w.phone, last_message_role: last?.role ?? null, last_message_at: last?.created_at ?? null } satisfies StalledCandidate;
    }));
    out.push(...batch);
  }
  return out;
}
