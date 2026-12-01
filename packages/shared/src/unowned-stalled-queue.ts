import { toAttentionItem, toAttentionList, type AttentionList } from "./attention-queue.js";

// "Sem retorno do cliente" (gestor): negócio ABERTO sem dono cuja última mensagem da conversa foi NOSSA (IA ou humano) e o cliente não voltou.
// Hoje esse caso é invisível: a fila "Precisam de resposta" só lista conversa em que o cliente falou por último, e o rodízio só roda quando
// a IA pede humano. Só leitura: não envia mensagem, não atribui dono, não mexe na cadência de follow-up. Funções PURAS (sem I/O).

export const UNOWNED_STALLED_DEFAULT_MINUTES = 120;
export const UNOWNED_STALLED_MIN_MINUTES = 30;
export const UNOWNED_STALLED_MAX_MINUTES = 24 * 60;

/** Piloto: só liga com a flag da organização explicitamente true (ausente = desligado). */
export function isUnownedStalledQueueEnabled(settings: { unowned_stalled_queue_enabled?: unknown } | null | undefined): boolean {
  return settings?.unowned_stalled_queue_enabled === true;
}

/** Tempo mínimo sem retorno (min). Ausente, não numérico ou fora de 30–1440 volta ao padrão/limites. */
export function resolveUnownedStalledMinutes(settings: { unowned_stalled_queue_minutes?: unknown } | null | undefined): number {
  const v = settings?.unowned_stalled_queue_minutes;
  if (typeof v !== "number" || !Number.isFinite(v)) return UNOWNED_STALLED_DEFAULT_MINUTES;
  return Math.min(UNOWNED_STALLED_MAX_MINUTES, Math.max(UNOWNED_STALLED_MIN_MINUTES, Math.round(v)));
}

/** Uma conversa de negócio sem dono, com a última mensagem dela. */
export interface StalledCandidate {
  conversation_id: string;
  contact_id: string;
  contact_name: string | null;
  contact_phone: string | null;
  /** Papel da última mensagem da conversa (contact | agent | human_agent | system). */
  last_message_role: string | null;
  last_message_at: string | null;
  /** Já está em outra lista do gestor (cliente aguardando / lead sem atendimento): não repete. */
  already_listed?: boolean;
}

/**
 * Entra: última mensagem é nossa (agent/human_agent), com pelo menos `minMinutes` sem retorno. Fica de fora: o cliente falou por último
 * (é caso da lista "aguardando resposta"), sem mensagem, mensagem com horário inválido, ou cliente já listado em outra categoria.
 * Um cliente por vez (a conversa mais antiga sem retorno vence). Ordem: mais antigo primeiro.
 */
export function buildUnownedStalledList(candidates: StalledCandidate[], opts: { now?: Date; minMinutes?: number; limit?: number }): AttentionList {
  const nowMs = (opts.now ?? new Date()).getTime();
  const min = opts.minMinutes ?? UNOWNED_STALLED_DEFAULT_MINUTES;
  const byContact = new Map<string, StalledCandidate>();
  for (const c of candidates) {
    if (c.already_listed) continue;
    if (c.last_message_role !== "agent" && c.last_message_role !== "human_agent") continue;
    const at = c.last_message_at ? Date.parse(c.last_message_at) : NaN;
    if (!Number.isFinite(at) || (nowMs - at) / 60_000 < min) continue;
    const prev = byContact.get(c.contact_id);
    if (!prev || at < Date.parse(prev.last_message_at!)) byContact.set(c.contact_id, c);
  }
  const items = [...byContact.values()].map((c) => toAttentionItem({
    kind: "awaiting", conversation_id: c.conversation_id, contact_id: c.contact_id, contact_name: c.contact_name, contact_phone: c.contact_phone,
    owner_user_id: null, is_human_takeover: false, waiting_since: c.last_message_at!, last_contact_at: c.last_message_at!, had_human_reply: false, unanswered_contents: [],
  }, nowMs));
  return toAttentionList(items, opts.limit ?? 10);
}
