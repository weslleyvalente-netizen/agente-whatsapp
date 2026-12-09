// "Nova oportunidade" iniciando a conversa pelo CRM: o vendedor digita o número, o sistema confirma no WhatsApp (UAZAPI /chat/check,
// que resolve o 9º dígito), cria contato + conversa JÁ no nome do responsável, abre o negócio e, se houver texto, envia a 1ª mensagem.
// Como a conversa nasce com dono (e em atendimento humano), a resposta do cliente não cai no rodízio nem na MarIAna.
// Toda a regra fica aqui, com dependências injetadas, para ser testada sem banco nem WhatsApp.
import { brazilPhoneCandidates, brazilPhoneVariants } from "@aula-agente/shared";

export type ContactRef = { id: string; name: string | null; phone: string };

/** Resultado da checagem no WhatsApp: verificado (com o número correto), ausente, ou não foi possível checar (UAZAPI fora do ar / sem token). */
export type WhatsappCheck = { kind: "verified"; phone: string } | { kind: "absent" } | { kind: "unverified" };

export interface InspectDeps {
  checkWhatsapp(candidates: string[]): Promise<WhatsappCheck>;
  findContact(phones: string[]): Promise<ContactRef | null>;
  findOpenConversation(contactId: string): Promise<{ id: string; assigned_to: string | null } | null>;
  findOpenOpportunity(contactId: string): Promise<{ id: string; owner_id: string | null } | null>;
  ownerName(userId: string): Promise<string | null>;
}

export type InspectContext = { userId: string; isManager: boolean };

export type NumberInspection =
  | { status: "ok"; phone: string; verified: boolean; contact: ContactRef | null }
  | { status: "invalid_number" }
  | { status: "not_on_whatsapp" }
  | { status: "owned_by_other"; phone: string; contact: ContactRef; owner_name: string | null }
  | { status: "has_open_opportunity"; phone: string; contact: ContactRef; opportunity_id: string };

/** Só os dígitos antes do "@" e só de JID de número (não LID/grupo). */
export function phoneFromJid(jid: string | null | undefined): string | null {
  const m = /^(\d{8,20})@s\.whatsapp\.net$/.exec(jid ?? "");
  return m ? m[1] : null;
}

export async function inspectNumber(deps: InspectDeps, ctx: InspectContext, rawPhone: string): Promise<NumberInspection> {
  const candidates = brazilPhoneCandidates(rawPhone);
  if (candidates.length === 0) return { status: "invalid_number" };

  const check = await deps.checkWhatsapp(candidates);
  if (check.kind === "absent") return { status: "not_on_whatsapp" };

  const searchPhones = check.kind === "verified" ? brazilPhoneVariants(check.phone) : candidates;
  const contact = await deps.findContact(searchPhones);
  const phone = check.kind === "verified" ? check.phone : contact?.phone ?? candidates[0];
  const verified = check.kind === "verified";
  if (!contact) return { status: "ok", phone, verified, contact: null };

  const [conversation, opportunity] = await Promise.all([deps.findOpenConversation(contact.id), deps.findOpenOpportunity(contact.id)]);
  if (!ctx.isManager) {
    const foreign = [conversation?.assigned_to, opportunity?.owner_id].find((o): o is string => !!o && o !== ctx.userId);
    if (foreign) return { status: "owned_by_other", phone, contact, owner_name: await deps.ownerName(foreign) };
  }
  if (opportunity) return { status: "has_open_opportunity", phone, contact, opportunity_id: opportunity.id };
  return { status: "ok", phone, verified, contact };
}

export interface StartInput {
  phone: string;
  contact_name?: string | null;
  first_message?: string | null;
  owner_id: string;
  // Demais campos do negócio (operação, estágio, próxima ação…) seguem para createOpportunity sem alteração.
  [key: string]: unknown;
}

export interface StartDeps extends InspectDeps {
  canAssign(ownerId: string): Promise<boolean>;
  ensureConversation(phone: string, name: string | null): Promise<{ conversation: { id: string; assigned_to: string | null }; contact: ContactRef }>;
  claimConversation(conversationId: string, ownerId: string): Promise<void>;
  createOpportunity(contactId: string, input: StartInput): Promise<{ id: string }>;
  sendFirstMessage(conversationId: string, content: string): Promise<void>;
}

export type StartResult =
  | Exclude<NumberInspection, { status: "ok" }>
  | { status: "owner_not_allowed" }
  | { status: "created"; opportunity: { id: string }; conversation_id: string; contact: ContactRef; message: "sent" | "failed" | "none"; message_error?: string };

export async function startOpportunity(deps: StartDeps, ctx: InspectContext, input: StartInput): Promise<StartResult> {
  const inspected = await inspectNumber(deps, ctx, input.phone);
  if (inspected.status !== "ok") return inspected;
  if (!ctx.isManager && !(await deps.canAssign(input.owner_id))) return { status: "owner_not_allowed" };

  const { conversation, contact } = await deps.ensureConversation(inspected.phone, input.contact_name?.trim() || null);
  // Cliente que volta herdou o vendedor anterior ao criar a conversa: não tira o lead dele por este caminho.
  if (!ctx.isManager && conversation.assigned_to && conversation.assigned_to !== ctx.userId) {
    return { status: "owned_by_other", phone: inspected.phone, contact, owner_name: await deps.ownerName(conversation.assigned_to) };
  }

  await deps.claimConversation(conversation.id, input.owner_id);
  const opportunity = await deps.createOpportunity(contact.id, input);

  const text = input.first_message?.trim();
  if (!text) return { status: "created", opportunity, conversation_id: conversation.id, contact, message: "none" };
  try {
    await deps.sendFirstMessage(conversation.id, text);
    return { status: "created", opportunity, conversation_id: conversation.id, contact, message: "sent" };
  } catch (err) {
    // O negócio e a conversa já existem: o vendedor só reenvia pela conversa. Não desfaz nada.
    return { status: "created", opportunity, conversation_id: conversation.id, contact, message: "failed", message_error: (err as Error).message };
  }
}
