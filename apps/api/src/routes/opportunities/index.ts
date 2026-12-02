import { z } from "zod";
import salesAttendanceRoutes from './sales-attendance.js';
import type { FastifyInstance } from "fastify";
import {
  isValidFreezeDate, toISODateInTimeZone, parseFunnelConversationParam, pickFunnelOpportunity,
  createOpportunitySchema,
  updateOpportunitySchema,
  changeOpportunityStageSchema,
  changeOpportunityOperationSchema,
  markOpportunityWonSchema,
  markOpportunityLostSchema,
  aggregateProposalMetrics, resolveBusinessCalendar,
} from "@aula-agente/shared";
import {
  freezeOpportunity, getUnidentifiedSalesContacts, listSalesReps,
  getAdminClient,
  getOrganizationById,
  createOpportunity,
  getOpportunityById,
  getOpportunitiesByOrganization,
  addOpportunityEvent,
  listOpenOpportunitiesForConversation,
  getContactById, getQualificationByConversationId, getOpportunityEvents, getOpenTasksByContact, decryptCpf,
} from "@aula-agente/database";
import {
  changeStage,
  changeOperation,
  markWon,
  markLost,
  updateOpportunityFields,
} from "../../services/opportunity.service.js";
import { authMiddleware } from "../../middleware/auth.js";
import { isLeadVisible, isManager, isSellerFilterEnabled, resolveLeadVisibility } from "../../lib/lead-visibility.js";
import { canAssignLead, canViewLead } from "../../lib/lead-access.js";
import { getAdOriginForOpportunity, type AdOrigin } from "../../services/lead-ad-origin.service.js";

import { attachContactState, enrichSalesWorkspace, getSalesTasksWithoutOpenBusiness } from "../../services/sales-workspace.service.js";
import { applyUrgent, buildUrgentByContact, loadUrgentSources, urgentCoverage } from "../../services/urgent-cards.service.js";

const VOID_LOCKED = "Negócio anulado: o gestor precisa desfazer a anulação antes de alterar.";

export default async function opportunityRoutes(app: FastifyInstance) {
  app.addHook("preHandler", authMiddleware);
  await salesAttendanceRoutes(app);

  app.get<{ Params: { organizationId: string }; Querystring: { operation?: string; status?: string } }>(
    "/organizations/:organizationId/opportunities",
    async (request, reply) => {
      const { organizationId } = request.params;
      const membership = request.user.memberships.find((m) => m.organization_id === organizationId);
      if (!membership) return reply.status(403).send({ error: "Access denied" });

      const db = getAdminClient();
      const [rows, organization] = await Promise.all([getOpportunitiesByOrganization(db, organizationId, request.query), getOrganizationById(db, organizationId)]);
      const leadDistributionEnabled = isSellerFilterEnabled(organization.settings);
      const viewer = resolveLeadVisibility({ role: membership.role, userId: request.user.id, leadDistributionEnabled });
      const enriched = await enrichSalesWorkspace(db, organizationId, rows, organization.settings.sales_workspace_enabled === true || organization.settings.sales_action_queue_enabled === true,
        leadDistributionEnabled ? { enabled: true, viewer } : undefined);
      // Cards "Urgente" (cliente esperando a loja). Atrás de flag; qualquer falha mantém o funil de sempre.
      let withUrgent = enriched;
      if (organization.settings.urgent_cards_enabled === true) {
        try { withUrgent = applyUrgent(enriched as any[], buildUrgentByContact(await loadUrgentSources(db, organizationId), new Date())) as typeof enriched; }
        catch (err) { request.log.error({ err, organizationId }, "urgent cards failed — funnel without urgency"); }
      }
      return attachContactState(db, organizationId, withUrgent);
    }
  );

  // Métricas de proposta (propostas identificadas, acompanhamento no prazo e conversão) por vendedor. Só gestor.
  app.get<{ Params: { organizationId: string }; Querystring: { days?: string } }>("/organizations/:organizationId/proposal-metrics", async (request, reply) => {
    const { organizationId } = request.params;
    const membership = request.user.memberships.find((m) => m.organization_id === organizationId);
    if (!membership || !isManager(membership.role)) return reply.status(403).send({ error: "Somente gestores" });
    const days = Math.min(Math.max(Number.parseInt(request.query.days ?? "30", 10) || 30, 1), 180);
    const db = getAdminClient();
    const org = await getOrganizationById(db, organizationId);
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const { data, error } = await db.from("proposal_followups").select("owner_user_id, sent_at, first_seller_followup_at, first_customer_reply_at, outcome, opportunities(status)")
      .eq("organization_id", organizationId).gte("sent_at", since).order("sent_at").limit(5000);
    // Migração ainda não aplicada: a tela mostra que não há dados, sem erro.
    if (error) return { available: false, days };
    const reps = await listSalesReps(db, organizationId);
    const names = Object.fromEntries(reps.map((r) => [r.user_id, r.display_name ?? "Vendedor"]));
    const rows = (data ?? []).map((r: any) => ({ ownerUserId: r.owner_user_id, sentAt: r.sent_at, firstSellerFollowupAt: r.first_seller_followup_at, firstCustomerReplyAt: r.first_customer_reply_at, outcome: r.outcome, opportunityStatus: r.opportunities?.status ?? null })); // anulado fica fora
    return { available: true, days, ...aggregateProposalMetrics(rows, resolveBusinessCalendar(org.settings.business_calendar), names) };
  });

  app.get<{ Params: { organizationId: string }; Querystring: { days?: string } }>("/organizations/:organizationId/closed-sales", async (request, reply) => {
    const { organizationId } = request.params;
    const membership = request.user.memberships.find(m => m.organization_id === organizationId);
    if (!membership || !isManager(membership.role)) return reply.status(403).send({ error: "Somente gestores" });
    const days = Math.min(Math.max(Number.parseInt(request.query.days ?? "30", 10) || 30, 1), 365);
    const db = getAdminClient();
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const { data: events, error } = await db.from("opportunity_events").select("opportunity_id,created_at")
      .eq("organization_id", organizationId).eq("event_type", "won").gte("created_at", since).order("created_at", { ascending: false }).limit(5000);
    if (error) return { available: false, days };
    const ids = [...new Set((events ?? []).map(event => event.opportunity_id))];
    if (!ids.length) return { available: true, days, sales: [], total: { count: 0, amount: 0 } };
    const [deals, reps, origins] = await Promise.all([
      db.from("opportunities").select("id,operation,sale_amount,owner_id,contact_id,wa_contacts(name,metadata)").eq("organization_id", organizationId).in("id", ids),
      listSalesReps(db, organizationId),
      db.from("opportunity_ad_origins").select("opportunity_id,campaign_name,ad_title,basis,platform").eq("organization_id", organizationId).in("opportunity_id", ids),
    ]);
    if (deals.error || origins.error) return { available: false, days };
    const repNames = new Map(reps.map(rep => [rep.user_id, rep.display_name]));
    const adOrigins = new Map((origins.data ?? []).map(origin => [origin.opportunity_id, origin]));
    const eventDates = new Map((events ?? []).map(event => [event.opportunity_id, event.created_at]));
    const sales = (deals.data ?? []).map((deal: any) => {
      const saved = deal.wa_contacts?.metadata?.lead_origin?.source;
      const ad = adOrigins.get(deal.id);
      return { id: deal.id, closedAt: eventDates.get(deal.id), seller: repNames.get(deal.owner_id) ?? "Sem vendedor", operation: deal.operation,
        amount: Number(deal.sale_amount ?? 0), origin: ad?.campaign_name ? `Campanha · ${ad.campaign_name}` : ad?.ad_title ? `Anúncio · ${ad.ad_title}` : saved ?? "Origem não informada",
        originEstimated: ad?.basis === "estimated" };
    });
    return { available: true, days, sales, total: { count: sales.length, amount: sales.reduce((sum, sale) => sum + sale.amount, 0) } };
  });

  // Prova de cobertura antes de tirar o quadro "Atraso no atendimento": casos do quadro sem card no funil. Só gestor.
  app.get<{ Params: { organizationId: string } }>("/organizations/:organizationId/urgent-coverage", async (request, reply) => {
    const { organizationId } = request.params;
    const membership = request.user.memberships.find((m) => m.organization_id === organizationId);
    if (!membership || !isManager(membership.role)) return reply.status(403).send({ error: "Somente gestores" });
    const db = getAdminClient();
    const [sources, rows, organization] = await Promise.all([
      loadUrgentSources(db, organizationId),
      getOpportunitiesByOrganization(db, organizationId, { status: "open" }),
      getOrganizationById(db, organizationId),
    ]);
    // Mesmo pipeline do funil (visão do gestor: todos os cards), com a urgência aplicada como se a flag estivesse ligada: a prova
    // vale ANTES de ligar urgent_cards_enabled e de tirar o quadro antigo.
    const now = new Date();
    const enriched = await enrichSalesWorkspace(db, organizationId, rows, true,
      isSellerFilterEnabled(organization.settings) ? { enabled: true, viewer: { mode: "all" } } : undefined);
    const cards = applyUrgent(enriched as any[], buildUrgentByContact(sources, now));
    return { ...urgentCoverage(sources, cards, now.toISOString()), urgentCardsEnabled: organization.settings.urgent_cards_enabled === true };
  });

  app.get<{Params:{organizationId:string}}>("/organizations/:organizationId/opportunities/pending-tasks",async(request,reply)=>{
    const orgId=request.params.organizationId;
    const member=request.user.memberships.find(m=>m.organization_id===orgId);
    if(!member)return reply.status(403).send({error:"Access denied"});
    const db=getAdminClient();const org=await getOrganizationById(db,orgId);
    if(org.settings.sales_action_queue_enabled!==true)return [];
    const tasks=await getSalesTasksWithoutOpenBusiness(db,orgId);
    const viewer=resolveLeadVisibility({role:member.role,userId:request.user.id,leadDistributionEnabled:isSellerFilterEnabled(org.settings)});
    if(viewer.mode==="all")return tasks;
    const repUsers=new Set((await listSalesReps(db,orgId)).map(r=>r.user_id));
    return tasks.filter((t:any)=>isLeadVisible(viewer,t.assignee_id,repUsers));
  });

  app.get<{Params:{organizationId:string}}>("/organizations/:organizationId/opportunities/unidentified",async(request,reply)=>{
    const orgId=request.params.organizationId;
    if(!request.user.memberships.some(m=>m.organization_id===orgId))return reply.status(403).send({error:"Access denied"});
    const db=getAdminClient();const org=await getOrganizationById(db,orgId);
    if(org.settings.sales_auto_pipeline_enabled!==true)return [];
    return getUnidentifiedSalesContacts(db,orgId);
  });

  /**
   * Destino de um deep link do funil (/opportunities?conversa=<id>): o negócio aberto do contato da conversa.
   * O vendedor só recebe o id de um negócio que já pode ver (isolamento por vendedor); caso contrário, null.
   */
  app.get<{ Params: { organizationId: string; conversationId: string } }>("/organizations/:organizationId/conversations/:conversationId/funnel-target", async (request, reply) => {
    const { organizationId } = request.params;
    const membership = request.user.memberships.find(m => m.organization_id === organizationId);
    if (!membership) return reply.status(403).send({ error: "Access denied" });
    const conversationId = parseFunnelConversationParam(request.params.conversationId);
    if (!conversationId) return reply.status(400).send({ error: "Conversa inválida" });
    const db = getAdminClient();
    const open = await listOpenOpportunitiesForConversation(db, organizationId, conversationId);
    // Filtra pelo que o vendedor pode ver ANTES de escolher: o negócio mais recente pode ser de outro vendedor.
    let visible = open;
    if (open.length && !isManager(membership.role)) {
      const org = await getOrganizationById(db, organizationId);
      const viewer = resolveLeadVisibility({ role: membership.role, userId: request.user.id, leadDistributionEnabled: isSellerFilterEnabled(org.settings) });
      if (viewer.mode === "own") {
        const repUsers = new Set((await listSalesReps(db, organizationId)).map(r => r.user_id));
        visible = open.filter(o => isLeadVisible(viewer, o.owner_id, repUsers));
      }
    }
    const picked = pickFunnelOpportunity(visible.map(o => ({ id: o.id, ownerId: o.owner_id, lastInteractionAt: o.last_interaction_at })));
    if (!picked) return { opportunity_id: null };
    return { opportunity_id: picked.id };
  });

  app.post<{Params:{opportunityId:string}}>("/opportunities/:opportunityId/freeze", async(request,reply)=>{
    const parsed=z.object({date:z.string().nullable(),reason:z.string().trim().min(1).max(2000)}).safeParse(request.body);
    if(!parsed.success) return reply.status(400).send({error:parsed.error.issues});
    if(parsed.data.date!==null && !isValidFreezeDate(parsed.data.date,toISODateInTimeZone(new Date()))) return reply.status(400).send({error:"Informe uma data futura válida"});
    const db=getAdminClient(); const o=await getOpportunityById(db,request.params.opportunityId);
    if(!request.user.memberships.some(m=>m.organization_id===o.organization_id)) return reply.status(403).send({error:"Access denied"});
    return freezeOpportunity(db,{organizationId:o.organization_id,opportunityId:o.id,actorId:request.user.id,date:parsed.data.date,reason:parsed.data.reason});
  });

  app.patch<{ Params: { opportunityId: string } }>("/opportunities/:opportunityId/origin", async (request, reply) => {
    const db = getAdminClient();
    const opportunity = await getOpportunityById(db, request.params.opportunityId);
    if (!request.user.memberships.some(m => m.organization_id === opportunity.organization_id)) return reply.status(403).send({ error: "Access denied" });
    const parsed = z.object({ source: z.enum(["site_wix", "facebook_ads", "instagram_ads", "meta_ads", "instagram_organic", "store_visit"]), evidence: z.string().trim().max(1000).optional() }).safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues });
    const contact = await getContactById(db, opportunity.contact_id);
    if (contact.organization_id !== opportunity.organization_id) return reply.status(403).send({ error: "Access denied" });
    const origin = { ...parsed.data, evidence: parsed.data.evidence || "Correção manual pela atendente", method: "manual", identified_at: new Date().toISOString(), changed_by_id: request.user.id };
    let query = db.from("wa_contacts").update({ metadata: { ...contact.metadata, lead_origin: origin } }).eq("organization_id", opportunity.organization_id).eq("id", contact.id);
    query = contact.metadata == null ? query.is("metadata", null) : query.eq("metadata", JSON.stringify(contact.metadata));
    const { data, error } = await query.select("id").maybeSingle();
    if (error) throw error;
    if (!data) return reply.status(409).send({ error: "Os dados mudaram. Atualize o card e tente novamente." });
    return { origin };
  });

  app.get<{ Params: { opportunityId: string }; Querystring: { revealCpf?: string } }>("/opportunities/:opportunityId/details", async (request, reply) => {
    const db = getAdminClient();
    const opportunity = await getOpportunityById(db, request.params.opportunityId);
    const detailMembership = request.user.memberships.find(m => m.organization_id === opportunity.organization_id);
    if (!detailMembership) return reply.status(403).send({ error: "Access denied" });
    if (!(await canViewLead(db, opportunity.organization_id, detailMembership.role, request.user.id, opportunity.owner_id))) return reply.status(403).send({ error: "Este lead pertence a outro vendedor" });
    const customer = await getContactById(db, opportunity.contact_id);
    if (customer.organization_id !== opportunity.organization_id) return reply.status(403).send({ error: "Access denied" });
    const { data: conversation, error } = await db.from("conversations").select("id,last_message_at,status").eq("organization_id", opportunity.organization_id).eq("contact_id", opportunity.contact_id).order("last_message_at", { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    const raw = conversation ? await getQualificationByConversationId(db, conversation.id) : null;
    const qualification = raw && raw.organization_id === opportunity.organization_id ? (() => {
      const { cpf_encrypted, cpf_hash, ...safe } = raw;
      return { ...safe, has_cpf: !!cpf_encrypted, cpf: request.query.revealCpf === "true" && cpf_encrypted ? decryptCpf(cpf_encrypted) : null };
    })() : null;
    const [events, tasks] = await Promise.all([getOpportunityEvents(db, opportunity.id), getOpenTasksByContact(db, opportunity.organization_id, opportunity.contact_id)]);
    // Origem por anúncio: complemento só de leitura; qualquer falha (ex.: tabela ainda não criada) não derruba os detalhes.
    let ad_origin: AdOrigin | null = null;
    try {
      ad_origin = await getAdOriginForOpportunity(db, opportunity);
    } catch (err) {
      request.log.warn({ err: (err as { message?: string })?.message, opportunityId: opportunity.id }, "Failed to load ad origin for opportunity details");
    }
    return { opportunity, customer: { id: customer.id, name: customer.name, phone: customer.phone }, conversation, qualification, events, tasks: tasks.filter(t => t.opportunity_id === opportunity.id || !t.opportunity_id), origin: customer.metadata?.lead_origin ?? null, ad_origin };
  });

  app.post<{ Params: { organizationId: string } }>(
    "/organizations/:organizationId/opportunities",
    async (request, reply) => {
      const { organizationId } = request.params;
      const membership = request.user.memberships.find((m) => m.organization_id === organizationId);
      if (!membership) return reply.status(403).send({ error: "Access denied" });

      const parseResult = createOpportunitySchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({ error: parseResult.error.issues });
      }

      const db = getAdminClient();

      const { data: contact } = await db
        .from("wa_contacts")
        .select("id")
        .eq("id", parseResult.data.contact_id)
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (!contact) {
        return reply.status(403).send({ error: "Contact does not belong to this organization" });
      }

      // Um contato com 2 negócios abertos trava o pipeline automático (sync_sales_pipeline e o "Pronto para assumir" exigem exatamente 1).
      // Tarefas humanas já abrem o negócio sozinhas (gatilho trg_human_task_opens_opportunity): devolve o existente em vez de duplicar.
      const { data: existingOpen, error: existingError } = await db
        .from("opportunities")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("contact_id", parseResult.data.contact_id)
        .eq("status", "open")
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (existingError) throw existingError;
      if (existingOpen?.operation_is_default === true) {
        // Card criado no encaminhamento para humano com operação só no padrão ("a confirmar"): o vendedor define o produto aqui; não é conflito.
        // Grava TUDO o que o vendedor enviou (mesmo schema/validação do create). `select("*")` mantém a rota viva se a coluna ainda não existir.
        if (!(await canViewLead(db, organizationId, membership.role, request.user.id, existingOpen.owner_id))) {
          return reply.status(403).send({ error: "Este lead pertence a outro vendedor" });
        }
        const d = parseResult.data;
        const optional = ["product", "product_model", "sale_amount", "credit_amount", "down_payment_amount", "bid_amount", "target_installment_amount", "term_months", "usage_purpose", "urgency", "main_objection", "commercial_notes", "last_interaction_at"] as const;
        const values: Record<string, unknown> = {
          operation: d.operation, initial_operation: d.operation, stage: d.stage, operation_is_default: false, next_action: d.next_action, next_action_due_date: d.next_action_due_date,
          last_progress_at: new Date().toISOString(),
        };
        for (const key of optional) if (d[key] !== undefined) values[key] = d[key];
        // Dono: só muda se a regra de atribuição do create permitir (gestor, a si mesmo ou a quem não é vendedor).
        if (d.owner_id !== existingOpen.owner_id && (await canAssignLead(db, organizationId, membership.role, request.user.id, d.owner_id))) values.owner_id = d.owner_id;
        const { data: updated, error: updateError } = await db.from("opportunities").update(values)
          .eq("id", existingOpen.id).eq("organization_id", organizationId).eq("status", "open").eq("operation_is_default", true).select("*").maybeSingle();
        if (updateError) throw updateError;
        // A marca caiu no meio do caminho (a automação confirmou o card): é o conflito normal.
        if (!updated) return reply.status(409).send({ error: "Este cliente já tem um negócio aberto. Abra o card existente em vez de criar outro.", opportunity_id: existingOpen.id });
        await addOpportunityEvent(db, {
          organization_id: organizationId, opportunity_id: existingOpen.id, event_type: "operation_changed",
          previous_value: { operation: existingOpen.operation, stage: existingOpen.stage }, new_value: { operation: d.operation, stage: d.stage },
          evidence: d.evidence ?? "Operação a confirmar definida pelo vendedor", changed_by_type: "human", changed_by_id: request.user.id,
        });
        return reply.status(200).send(updated);
      }
      if (existingOpen) {
        return reply.status(409).send({ error: "Este cliente já tem um negócio aberto. Abra o card existente em vez de criar outro.", opportunity_id: existingOpen.id });
      }

      const opportunity = await createOpportunity(db, {
        organization_id: organizationId,
        contact_id: parseResult.data.contact_id,
        operation: parseResult.data.operation,
        stage: parseResult.data.stage,
        status: "open",
        product: parseResult.data.product ?? null,
        product_model: parseResult.data.product_model ?? null,
        initial_operation: parseResult.data.operation,
        sale_amount: parseResult.data.sale_amount ?? null,
        credit_amount: parseResult.data.credit_amount ?? null,
        down_payment_amount: parseResult.data.down_payment_amount ?? null,
        bid_amount: parseResult.data.bid_amount ?? null,
        target_installment_amount: parseResult.data.target_installment_amount ?? null,
        term_months: parseResult.data.term_months ?? null,
        usage_purpose: parseResult.data.usage_purpose ?? null,
        urgency: parseResult.data.urgency ?? null,
        main_objection: parseResult.data.main_objection ?? null,
        commercial_notes: parseResult.data.commercial_notes ?? null,
        owner_id: parseResult.data.owner_id,
        next_action: parseResult.data.next_action,
        next_action_due_date: parseResult.data.next_action_due_date,
        waiting_on: null,
        waiting_on_until: null,
        last_interaction_at: parseResult.data.last_interaction_at ?? null,
        last_progress_at: new Date().toISOString(),
        lost_reason: null,
        resume_date: null,
        ...(parseResult.data.created_at ? { created_at: parseResult.data.created_at } : {}),
      });

      await addOpportunityEvent(db, {
        organization_id: organizationId,
        opportunity_id: opportunity.id,
        event_type: "created",
        previous_value: null,
        new_value: { operation: opportunity.operation, stage: opportunity.stage },
        evidence: parseResult.data.evidence ?? "Oportunidade criada manualmente",
        changed_by_type: "human",
        changed_by_id: request.user.id,
      });

      return reply.status(201).send(opportunity);
    }
  );

  app.patch<{ Params: { opportunityId: string } }>("/opportunities/:opportunityId", async (request, reply) => {
    const parseResult = updateOpportunitySchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({ error: parseResult.error.issues });
    }

    const db = getAdminClient();
    const existing = await getOpportunityById(db, request.params.opportunityId);
    const membership = request.user.memberships.find((m) => m.organization_id === existing.organization_id);
    if (!membership) return reply.status(403).send({ error: "Access denied" });
    if (existing.status === "void") return reply.status(409).send({ error: VOID_LOCKED });

    return updateOpportunityFields(db, request.params.opportunityId, parseResult.data);
  });

  app.post<{ Params: { opportunityId: string } }>(
    "/opportunities/:opportunityId/stage",
    async (request, reply) => {
      const parseResult = changeOpportunityStageSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({ error: parseResult.error.issues });
      }

      const db = getAdminClient();
      const existing = await getOpportunityById(db, request.params.opportunityId);
      const membership = request.user.memberships.find((m) => m.organization_id === existing.organization_id);
      if (!membership) return reply.status(403).send({ error: "Access denied" });
      if (existing.status === "void") return reply.status(409).send({ error: VOID_LOCKED });

      try {
        if (!isManager(membership.role) && (await getOrganizationById(db,existing.organization_id))?.settings.sales_attendance_pilot_enabled===true) {
          return reply.status(409).send({error:'Use Concluir atendimento e confirme o resultado com o próximo retorno.'});
        }
        const opportunity = await changeStage(
          db,
          request.params.opportunityId,
          parseResult.data.stage,
          parseResult.data.evidence,
          { type: "human", id: request.user.id }
        );
        return opportunity;
      } catch (err) {
        return reply.status(400).send({ error: (err as Error).message });
      }
    }
  );

  app.post<{ Params: { opportunityId: string } }>(
    "/opportunities/:opportunityId/operation",
    async (request, reply) => {
      const parseResult = changeOpportunityOperationSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({ error: parseResult.error.issues });
      }

      const db = getAdminClient();
      const existing = await getOpportunityById(db, request.params.opportunityId);
      const membership = request.user.memberships.find((m) => m.organization_id === existing.organization_id);
      if (!membership) return reply.status(403).send({ error: "Access denied" });
      if (existing.status === "void") return reply.status(409).send({ error: VOID_LOCKED });

      return changeOperation(db, request.params.opportunityId, parseResult.data.operation, parseResult.data.evidence, {
        type: "human",
        id: request.user.id,
      });
    }
  );

  // Anular / desfazer anulação (negócio que nunca foi oportunidade comercial válida). Só gestor, motivo obrigatório; o banco confere
  // o papel de novo, grava a auditoria e bloqueia qualquer outra mudança de status do anulado.
  for (const action of ["void", "unvoid"] as const) {
    app.post<{ Params: { opportunityId: string } }>(`/opportunities/:opportunityId/${action}`, async (request, reply) => {
      const reason = typeof (request.body as any)?.reason === "string" ? (request.body as any).reason.trim() : "";
      if (reason.length < 10 || reason.length > 500) return reply.status(400).send({ error: "Informe o motivo (10 a 500 caracteres)" });
      const db = getAdminClient();
      const existing = await getOpportunityById(db, request.params.opportunityId);
      const membership = request.user.memberships.find((m) => m.organization_id === existing.organization_id);
      if (!membership || !isManager(membership.role)) return reply.status(403).send({ error: "Somente gestores" });
      const { data, error } = await db.rpc(`${action}_opportunity`, { p_opportunity: request.params.opportunityId, p_actor: request.user.id, p_reason: reason });
      if (error) return reply.status(error.code === "42501" ? 403 : error.code === "23514" ? 409 : 500).send({ error: error.message });
      return data;
    });
  }

  app.post<{ Params: { opportunityId: string } }>("/opportunities/:opportunityId/won", async (request, reply) => {
    const parseResult = markOpportunityWonSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({ error: parseResult.error.issues });
    }

    const db = getAdminClient();
    const existing = await getOpportunityById(db, request.params.opportunityId);
    const membership = request.user.memberships.find((m) => m.organization_id === existing.organization_id);
    if (!membership) return reply.status(403).send({ error: "Access denied" });
    if (existing.status === "void") return reply.status(409).send({ error: VOID_LOCKED });

    const contact = await getContactById(db, existing.contact_id);
    if (contact.organization_id !== existing.organization_id) return reply.status(403).send({ error: "Access denied" });
    const currentMetadata = (contact.metadata ?? {}) as Record<string, unknown>;
    const currentOrigin = currentMetadata.lead_origin as Record<string, unknown> | undefined;
    if (!currentOrigin?.source) {
      const { error } = await db.from("wa_contacts").update({ metadata: { ...currentMetadata, lead_origin: { source: parseResult.data.lead_origin_source, evidence: "Informado pelo vendedor ao fechar a venda", method: "manual", identified_at: new Date().toISOString(), changed_by_id: request.user.id } } }).eq("organization_id", existing.organization_id).eq("id", contact.id);
      if (error) throw error;
    }
    return markWon(db, request.params.opportunityId, parseResult.data.evidence, parseResult.data.sale_amount, { type: "human", id: request.user.id });
  });

  app.post<{ Params: { opportunityId: string } }>("/opportunities/:opportunityId/lost", async (request, reply) => {
    const parseResult = markOpportunityLostSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({ error: parseResult.error.issues });
    }

    const db = getAdminClient();
    const existing = await getOpportunityById(db, request.params.opportunityId);
    const membership = request.user.memberships.find((m) => m.organization_id === existing.organization_id);
    if (!membership) return reply.status(403).send({ error: "Access denied" });
    if (existing.status === "void") return reply.status(409).send({ error: VOID_LOCKED });

    return markLost(
      db,
      request.params.opportunityId,
      parseResult.data.evidence,
      parseResult.data.lost_reason,
      parseResult.data.resume_date ?? null,
      { type: "human", id: request.user.id }
    );
  });
}
