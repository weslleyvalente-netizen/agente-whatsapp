// "Nova oportunidade" com conversa iniciada pelo CRM (número digitado + 1ª mensagem livre). Regras em services/start-opportunity.service.ts.
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { startOpportunitySchema } from "@aula-agente/shared";
import {
  getAdminClient, getAgentsByOrganization, getInstancesByOrganization, getConversationById, updateConversation,
  createOpportunity, addOpportunityEvent, listSalesReps,
} from "@aula-agente/database";
import { targetFromInstance, uazapiCheckNumbers } from "@aula-agente/agent-runtime";
import { authMiddleware } from "../../middleware/auth.js";
import { isManager } from "../../lib/lead-visibility.js";
import { canAssignLead } from "../../lib/lead-access.js";
import { ensureConversation } from "../../services/conversation.service.js";
import { sendPanelMessage } from "../../services/message-send.service.js";
import {
  inspectNumber, phoneFromJid, startOpportunity, type StartDeps, type StartInput, type WhatsappCheck,
} from "../../services/start-opportunity.service.js";

class NoChannelError extends Error {}

type Db = ReturnType<typeof getAdminClient>;

/** Instância + agente ativos da organização (mesma escolha do formulário do site). Prefere a instância em UAZAPI. */
async function loadChannel(db: Db, organizationId: string) {
  const agent = (await getAgentsByOrganization(db, organizationId)).find((a) => a.is_active);
  const instances = (await getInstancesByOrganization(db, organizationId)) as Array<Record<string, any>>;
  const mine = agent ? instances.filter((i) => i.active_agent_id === agent.id) : [];
  const instance = mine.find((i) => i.provider === "uazapi") ?? mine[0];
  if (!agent || !instance) throw new NoChannelError("Nenhum WhatsApp ativo para iniciar a conversa");
  return { agent, instance };
}

/** UAZAPI /chat/check com as duas formas do número. Qualquer falha (sem UAZAPI, token, rede) vira "não verificado": o vendedor segue com aviso. */
async function checkWhatsapp(db: Db, organizationId: string, candidates: string[]): Promise<WhatsappCheck> {
  try {
    const { instance } = await loadChannel(db, organizationId);
    const target = targetFromInstance(instance as { instance_name: string; provider?: string | null; provider_token_encrypted?: string | null });
    if (target.provider !== "uazapi") return { kind: "unverified" };
    const rows = await uazapiCheckNumbers(target.token, candidates);
    for (const q of candidates) {
      const hit = rows.find((r) => r.query.replace(/\D/g, "") === q && r.isInWhatsapp);
      if (hit) return { kind: "verified", phone: phoneFromJid(hit.jid) ?? q };
    }
    const any = rows.find((r) => r.isInWhatsapp);
    if (any) return { kind: "verified", phone: phoneFromJid(any.jid) ?? any.query.replace(/\D/g, "") };
    return rows.length > 0 && rows.every((r) => !r.error) ? { kind: "absent" } : { kind: "unverified" };
  } catch (err) {
    console.warn(JSON.stringify({ event: "start_opportunity_check_failed", organizationId, error: (err as Error).message }));
    return { kind: "unverified" };
  }
}

function buildDeps(db: Db, organizationId: string, userId: string, role: string): StartDeps {
  return {
    checkWhatsapp: (candidates) => checkWhatsapp(db, organizationId, candidates),
    async findContact(phones) {
      const { data, error } = await db.from("wa_contacts").select("id, name, phone").eq("organization_id", organizationId)
        .in("phone", phones).order("updated_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data ?? null;
    },
    async findOpenConversation(contactId) {
      const { data, error } = await db.from("conversations").select("id, assigned_to").eq("organization_id", organizationId)
        .eq("contact_id", contactId).eq("status", "open").order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data ?? null;
    },
    async findOpenOpportunity(contactId) {
      const { data, error } = await db.from("opportunities").select("id, owner_id").eq("organization_id", organizationId)
        .eq("contact_id", contactId).eq("status", "open").order("created_at", { ascending: true }).limit(1).maybeSingle();
      if (error) throw error;
      return data ?? null;
    },
    async ownerName(id) {
      const reps = await listSalesReps(db, organizationId);
      return reps.find((r) => r.user_id === id)?.display_name ?? null;
    },
    canAssign: (ownerId) => canAssignLead(db, organizationId, role, userId, ownerId),
    async ensureConversation(phone, name) {
      const { agent, instance } = await loadChannel(db, organizationId);
      const { conversation, contact } = await ensureConversation({
        organizationId, agentId: agent.id, instanceId: instance.id, phone, contactName: name, contactPhotoUrl: null,
      });
      return { conversation: { id: conversation.id, assigned_to: conversation.assigned_to ?? null }, contact: { id: contact.id, name: contact.name ?? null, phone: contact.phone } };
    },
    // Dono + atendimento humano: o rodízio respeita o dono existente e a MarIAna não responde por cima do vendedor.
    async claimConversation(conversationId, ownerId) {
      await updateConversation(db, conversationId, { assigned_to: ownerId, is_human_takeover: true, human_takeover_at: new Date().toISOString() });
    },
    async createOpportunity(contactId, input) {
      const d = input as unknown as z.infer<typeof startOpportunitySchema>;
      const opportunity = await createOpportunity(db, {
        organization_id: organizationId,
        contact_id: contactId,
        operation: d.operation,
        stage: d.stage,
        status: "open",
        product: d.product ?? null,
        product_model: d.product_model ?? null,
        initial_operation: d.operation,
        sale_amount: d.sale_amount ?? null,
        credit_amount: d.credit_amount ?? null,
        down_payment_amount: d.down_payment_amount ?? null,
        bid_amount: d.bid_amount ?? null,
        target_installment_amount: d.target_installment_amount ?? null,
        term_months: d.term_months ?? null,
        usage_purpose: d.usage_purpose ?? null,
        urgency: d.urgency ?? null,
        main_objection: d.main_objection ?? null,
        commercial_notes: d.commercial_notes ?? null,
        owner_id: d.owner_id,
        next_action: d.next_action,
        next_action_due_date: d.next_action_due_date,
        waiting_on: null,
        waiting_on_until: null,
        last_interaction_at: d.last_interaction_at ?? null,
        last_progress_at: new Date().toISOString(),
        lost_reason: null,
        resume_date: null,
      });
      await addOpportunityEvent(db, {
        organization_id: organizationId,
        opportunity_id: opportunity.id,
        event_type: "created",
        previous_value: null,
        new_value: { operation: opportunity.operation, stage: opportunity.stage },
        evidence: d.evidence ?? "Oportunidade criada manualmente com conversa iniciada pelo CRM",
        changed_by_type: "human",
        changed_by_id: userId,
      });
      return opportunity;
    },
    async sendFirstMessage(conversationId, content) {
      const conversation = await getConversationById(db, conversationId);
      await sendPanelMessage({ conversation, content, actorUserId: userId });
    },
  };
}

const checkSchema = z.object({ phone: z.string().trim().min(1).max(30) });

const MESSAGES = {
  invalid_number: "Número inválido. Informe DDD e telefone.",
  not_on_whatsapp: "Este número não está no WhatsApp.",
  owner_not_allowed: "Somente o gestor define outro vendedor como responsável.",
} as const;

export default async function startConversationRoutes(app: FastifyInstance) {
  app.addHook("preHandler", authMiddleware);

  app.post<{ Params: { organizationId: string } }>("/organizations/:organizationId/opportunities/check-number", async (request, reply) => {
    const { organizationId } = request.params;
    const membership = request.user.memberships.find((m) => m.organization_id === organizationId);
    if (!membership) return reply.status(403).send({ error: "Access denied" });
    const parsed = checkSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues });

    const db = getAdminClient();
    const deps = buildDeps(db, organizationId, request.user.id, membership.role);
    return inspectNumber(deps, { userId: request.user.id, isManager: isManager(membership.role) }, parsed.data.phone);
  });

  app.post<{ Params: { organizationId: string } }>("/organizations/:organizationId/opportunities/start", async (request, reply) => {
    const { organizationId } = request.params;
    const membership = request.user.memberships.find((m) => m.organization_id === organizationId);
    if (!membership) return reply.status(403).send({ error: "Access denied" });
    const parsed = startOpportunitySchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues });

    const db = getAdminClient();
    const deps = buildDeps(db, organizationId, request.user.id, membership.role);
    let result;
    try {
      result = await startOpportunity(deps, { userId: request.user.id, isManager: isManager(membership.role) }, parsed.data as StartInput);
    } catch (err) {
      if (err instanceof NoChannelError) return reply.status(409).send({ error: err.message });
      throw err;
    }

    switch (result.status) {
      case "created":
        return reply.status(201).send({
          opportunity: result.opportunity, conversation_id: result.conversation_id, contact: result.contact,
          message: result.message, ...(result.message_error ? { message_error: result.message_error } : {}),
        });
      case "invalid_number":
        return reply.status(400).send({ status: result.status, error: MESSAGES.invalid_number });
      case "not_on_whatsapp":
        return reply.status(422).send({ status: result.status, error: MESSAGES.not_on_whatsapp });
      case "owner_not_allowed":
        return reply.status(403).send({ status: result.status, error: MESSAGES.owner_not_allowed });
      case "owned_by_other":
        return reply.status(409).send({
          status: result.status, owner_name: result.owner_name,
          error: `Este cliente já está com ${result.owner_name ?? "outro vendedor"}. Peça ao gestor para passar o lead.`,
        });
      case "has_open_opportunity":
        return reply.status(409).send({
          status: result.status, opportunity_id: result.opportunity_id,
          error: "Este cliente já tem um negócio aberto. Abra o card existente em vez de criar outro.",
        });
    }
  });
}
