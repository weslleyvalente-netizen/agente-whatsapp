import { Worker } from "bullmq";
import {
  QUEUE_NAMES,
  DEFAULT_FOLLOWUP_AUTOMATICO,
  DEFAULT_TASK_RULES,
  decideFollowupStage,
  decideFollowupGate,
  shouldConsiderAutomaticFollowup,
  shouldFlagStalledNegotiation,
  shouldAlertStalledNegotiation,
  isWithinBusinessHours,
  toISODateInTimeZone,
  isFarewellMetadata,
} from "@aula-agente/shared";
import type { StaleConversationFollowupJobData } from "@aula-agente/queue";
import { getRedisConnection, getStaleConversationFollowupQueue, getSendMessageQueue } from "@aula-agente/queue";
import {
  hasFrozenContact,
  getAdminClient,
  getAllOrganizations,
  getAgentsByOrganization,
  getStaleWaitingConversations,
  getStalePricedConversations,
  getConversationById,
  getRecentMessages,
  getLastContactMessage,
  getOpenTaskByConversation,
  getOpenTaskByContactAndType,
  getLatestTaskByConversationAndType,
  getTaskEvents,
  hasOpportunitySignalTask,
  getOpenOpportunitiesByContact,
  getStalledNegotiationEvidence,
  createTaskWithDedup,
  updateConversation,
  addTaskEvent,
  createMessage,
  OPEN_TASK_STATUSES,
} from "@aula-agente/database";
import { resolveApiKey, runAgent } from "@aula-agente/agent-runtime";
import { acquireConversationLock, releaseConversationLock } from "../lib/lock.js";
import { buildFollowupNudgeMessage } from "../lib/followup-nudge.js";
import { runLowIntentCadenceCheck } from "./low-intent-followup.js";
import { runLiberaCredResumptionCheck } from "./libera-cred-resumption.js";

import {runScheduledAdClosureCheck} from "./scheduled-ad-closure.js";
import {runSilenceRetirementCheck} from "./silence-retirement.js";
import { runNoReplyClosureCheck } from "./no-reply-closure.js";
import { runReturningCustomerCheck } from "./returning-customer.js";
import { modelGenerate } from "../lib/returning-customer-intent.js";
import { createModel } from "@aula-agente/agent-runtime";

import { runUnlessDisabled } from "@aula-agente/shared";
const CHECK_INTERVAL_MS = 15 * 60 * 1000;

// A conversation silent for longer than this never enters the auto-followup
// cycle — well clear of the 1h/23h stage windows, so it only excludes
// conversations that were already stale before this tick (or this feature)
// ever considered them.
const MAX_STALENESS_HOURS = 72;

// A priced negotiation with no message from either side for this long gets
// flagged regardless of who spoke last — the AI's own stale-conversation
// follow-up above only nudges when Helena herself sent the last message, so
// a negotiation that went cold right after a human took over (and then
// stopped following up) would otherwise never surface anywhere.
const STALLED_NEGOTIATION_DAYS = 3;

// Once-per-stretch: creates a stalled_negotiation task for a priced deal
// that's gone quiet, but only if one isn't already open for this
// conversation — otherwise every 15-minute tick would re-fire on the same
// stretch of silence. Returns how many tasks it created, for the tick's
// summary log.
async function runStalledNegotiationCheck(
  db: ReturnType<typeof getAdminClient>,
  org: { id: string }
): Promise<number> {
  const cutoffISO = new Date(Date.now() - STALLED_NEGOTIATION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const stalePriced = await getStalePricedConversations(db, org.id, cutoffISO);
  let created = 0;

  for (const row of stalePriced) {
    try {
      if(await hasFrozenContact(db,org.id,row.contact_id,true)) continue;
      const priorTask = await getLatestTaskByConversationAndType(
        db,
        org.id,
        row.conversation_id,
        "stalled_negotiation"
      );
      // Anchored to last_message_at, not "is there currently an open
      // task": a human cancelling or completing this alert to correctly
      // dismiss a dead negotiation (no new message sent) must not bring
      // it right back on the next 15-minute tick. Real bug, present since
      // at least 2026-09-10: the old open-task-only check recreated this
      // task every ~15-30 min forever for the same still-stale
      // conversation the instant a human dismissed it.
      if (!shouldFlagStalledNegotiation(priorTask?.created_at ?? null, row.last_message_at)) continue;
      // Only real, advanced negotiations deserve a human alert: a price the AI
      // merely collected from a lead that never engaged is not one.
      if (!shouldAlertStalledNegotiation(await getStalledNegotiationEvidence(db, org.id, row.conversation_id, row.contact_id))) continue;

      const daysStale = Math.round((Date.now() - new Date(row.last_message_at).getTime()) / 86_400_000);
      const formattedAmount = row.sale_amount.toLocaleString("pt-BR", { minimumFractionDigits: 2 });

      await createTaskWithDedup(db, {
        organization_id: org.id,
        contact_id: row.contact_id,
        conversation_id: row.conversation_id,
        type: "stalled_negotiation",
        description: `Negociação de R$ ${formattedAmount} parada há ${daysStale} dias, sem mensagem de nenhum lado.`,
        reason: `Sem atividade há ${daysStale} dias numa negociação já precificada.`,
        priority: "high",
        due_date: toISODateInTimeZone(new Date()),
        created_by_type: "ai",
        created_by_id: null,
      });
      created++;
    } catch (err) {
      console.error(
        `Stale-conversation-followup: error in stalled-negotiation check for conversation ${row.conversation_id}:`,
        err
      );
    }
  }

  return created;
}

// The worker's original behavior (before followup_automatico existed): no
// AI messaging, just a customer_unresponsive task once the org's own
// stale_conversation_hours elapses. Runs for any agent that hasn't opted
// into the newer stage-based AI auto-followup below. Returns how many
// tasks it created, for the tick's summary log.
async function runBaselineTaskCheck(
  db: ReturnType<typeof getAdminClient>,
  org: { id: string; settings: unknown },
  agentId: string,
  excluded = new Set<string>()
): Promise<number> {
  const staleHours =
    (org.settings as { task_rules?: { stale_conversation_hours?: number } })?.task_rules
      ?.stale_conversation_hours ?? DEFAULT_TASK_RULES.stale_conversation_hours;
  const cutoffISO = new Date(Date.now() - staleHours * 60 * 60 * 1000).toISOString();

  const staleConversations = await getStaleWaitingConversations(db, org.id, agentId, cutoffISO);
  let created = 0;

  for (const conversation of staleConversations) {
    if (excluded.has(conversation.id)) continue;
    try {
      if(await hasFrozenContact(db,org.id,conversation.contact_id,true))continue;
      const openTask = await getOpenTaskByConversation(db, org.id, conversation.id);
      if (openTask) continue;

      // Don't re-fire for the same stretch of silence: only create another
      // customer_unresponsive task if the customer has spoken since the last one.
      const priorAutoTask = await getLatestTaskByConversationAndType(
        db,
        org.id,
        conversation.id,
        "customer_unresponsive"
      );
      if (priorAutoTask && conversation.last_message_at <= priorAutoTask.created_at) continue;

      const hasSignal = await hasOpportunitySignalTask(db, org.id, conversation.contact_id);
      if (!hasSignal) continue;
      // Conversa encerrada por despedida automática: o silêncio é esperado, não vira tarefa de "parou de responder".
      const [lastMessage] = await getRecentMessages(db, conversation.id, 1);
      if (isFarewellMetadata(lastMessage?.metadata)) continue;

      // createTaskWithDedup keys off (contact_id, type), not conversation_id
      // — if this same contact has an older open customer_unresponsive task
      // tied to a DIFFERENT conversation, it would silently rewrite that
      // other task's description/reason to describe *this* conversation's
      // staleness instead. Skip rather than corrupt someone else's task.
      const contactOpenTask = await getOpenTaskByContactAndType(
        db,
        org.id,
        conversation.contact_id,
        "customer_unresponsive"
      );
      if (contactOpenTask && contactOpenTask.conversation_id !== conversation.id) continue;

      await createTaskWithDedup(db, {
        organization_id: org.id,
        contact_id: conversation.contact_id,
        conversation_id: conversation.id,
        type: "customer_unresponsive",
        description: `Cliente parou de responder há mais de ${staleHours}h, com sinal de oportunidade em aberto.`,
        reason: `Sem resposta há mais de ${staleHours}h`,
        priority: "high",
        due_date: toISODateInTimeZone(new Date()),
        created_by_type: "ai",
        created_by_id: null,
      });
      created++;
    } catch (err) {
      console.error(
        `Stale-conversation-followup: error in baseline task check for conversation ${conversation.id}:`,
        err
      );
    }
  }

  return created;
}

export function startStaleConversationFollowupWorker() {
  const worker = new Worker<StaleConversationFollowupJobData>(
    QUEUE_NAMES.STALE_CONVERSATION_FOLLOWUP,
    async () => { await runUnlessDisabled("stale-conversation-followup", async () => {
      const db = getAdminClient();
      const organizations = await getAllOrganizations(db);
      let sent = 0;
      let created = 0;
      let stalledFlagged = 0;
      let liberaCredCreated = 0;
      let liberaCredEscalated = 0;
      let liberaCredSuggestedLost = 0;

      for (const org of organizations) {
        const scheduledClosures = await runScheduledAdClosureCheck(db, org);
        try { await runSilenceRetirementCheck(db, org); } catch (err) { console.error(`Stale-conversation-followup: silence retirement failed for org ${org.id}:`, err); }
        stalledFlagged += await runStalledNegotiationCheck(db, org);

        const agents = await getAgentsByOrganization(db, org.id);

        // Flags próprias (desligadas por padrão): cada rotina retorna na hora quando a sua está desligada.
        try {
          const nr = await runNoReplyClosureCheck(db, org);
          if (nr.queued || nr.applied) console.log(`Stale-conversation-followup: no-reply closure org ${org.id}:`, nr);
        } catch (err) { console.error(`Stale-conversation-followup: no-reply closure failed for org ${org.id}:`, err); }
        try {
          const agent = agents.find((a) => a.is_active);
          if (agent && org.settings.returning_customer_card_enabled === true) {
            const model = createModel(agent.provider, agent.model, await resolveApiKey(org.id, agent.provider));
            const rc = await runReturningCustomerCheck(db, org, modelGenerate(model));
            if (rc.evaluated) console.log(`Stale-conversation-followup: returning customer org ${org.id}:`, rc);
          }
        } catch (err) { console.error(`Stale-conversation-followup: returning customer failed for org ${org.id}:`, err); }

        for (const agent of agents) {
          if (!agent.is_active) continue;

          // Independent of followup_automatico below — the LiberaCred
          // resumption cadence (Fase 2, item 5) has its own flag
          // (libera_cred_resumption_enabled) and returns immediately when
          // it's off, same as every other check in this tick.
          try {
            const liberaCredResult = await runLiberaCredResumptionCheck(db, org, agent);
            liberaCredCreated += liberaCredResult.created;
            liberaCredEscalated += liberaCredResult.escalated;
            liberaCredSuggestedLost += liberaCredResult.suggestedLost;
          } catch (err) {
            console.error(`Stale-conversation-followup: error in LiberaCred resumption check for org ${org.id}:`, err);
          }

          const followupConfig = agent.tools_config.followup_automatico ?? DEFAULT_FOLLOWUP_AUTOMATICO;

          const lowIntentHandled = await runLowIntentCadenceCheck(db, org, agent.id, new Date(), {
            start: followupConfig.janela_inicio_hora ?? DEFAULT_FOLLOWUP_AUTOMATICO.janela_inicio_hora,
            end: followupConfig.janela_fim_hora ?? DEFAULT_FOLLOWUP_AUTOMATICO.janela_fim_hora,
          });

          for(const id of scheduledClosures)lowIntentHandled.add(id);

          // AI auto-messaging is off for this agent (the default — every
          // existing org until it explicitly opts in). Fall back to this
          // worker's pre-followup-automático behavior: just alert staff with
          // a customer_unresponsive task once the conversation goes stale,
          // per the org's own stale_conversation_hours. Without this branch,
          // every org that never opted into AI auto-messaging would silently
          // stop getting these staff alerts entirely on deploy.
          if (!followupConfig.ativo) {
            created += await runBaselineTaskCheck(db, org, agent.id, lowIntentHandled);
            continue;
          }

          const cutoffISO = new Date(
            Date.now() - followupConfig.primeiro_followup_horas * 60 * 60 * 1000
          ).toISOString();

          const staleConversations = await getStaleWaitingConversations(db, org.id, agent.id, cutoffISO);

          for (const conversation of staleConversations) {
            if (lowIntentHandled.has(conversation.id)) continue;
            try {
              if(await hasFrozenContact(db,org.id,conversation.contact_id,true)) continue;
              // Correction #1 (see plan's Global Constraints): only the real
              // last message tells us whether Helena is the one waiting.
              const lastMessages = await getRecentMessages(db, conversation.id, 1);
              const lastMessage = lastMessages[0];
              // Mensagem da IA que falhou ao enviar (send_failed_at) não conta como resposta entregue: não há "silêncio do cliente" a cobrar.
              if (!shouldConsiderAutomaticFollowup(lastMessage?.role ?? null, lastMessage?.metadata)) continue;

              // Correction #2: anchor the two windows to when the customer
              // actually went quiet, not to last_message_at (which Helena's
              // own follow-up sends would otherwise keep bumping forward).
              const lastContact = await getLastContactMessage(db, conversation.id);
              const anchorISO = lastContact?.created_at ?? conversation.created_at;
              const hoursSilent = (Date.now() - new Date(anchorISO).getTime()) / (1000 * 60 * 60);

              // Don't reach back and surprise-message someone who's been
              // silent for ages before this feature (or this conversation)
              // ever considered them — only conversations that went quiet
              // recently get auto-followed-up. Well clear of the 1h/23h
              // cycle, so it never interrupts an in-flight stage 1 -> 2.
              if (hoursSilent > MAX_STALENESS_HOURS) continue;

              const existingTask = await getLatestTaskByConversationAndType(
                db,
                org.id,
                conversation.id,
                "customer_unresponsive"
              );
              const events = existingTask ? await getTaskEvents(db, existingTask.id) : [];
              const stage1AlreadySent = events.some(
                (e) => e.event_type === "auto_followup_stage_1" && e.created_at > anchorISO
              );
              const stage2AlreadySent = events.some(
                (e) => e.event_type === "auto_followup_stage_2" && e.created_at > anchorISO
              );

              const decision = decideFollowupStage({
                hoursSinceCustomerReply: hoursSilent,
                primeiroFollowupHoras: followupConfig.primeiro_followup_horas,
                segundoFollowupHoras: followupConfig.segundo_followup_horas,
                stage1AlreadySent,
                stage2AlreadySent,
              });

              if (decision === "none") continue;

              // Business-hours window — a due follow-up outside it isn't
              // lost, just skipped for this tick: decideFollowupStage has
              // no time decay, so it re-evaluates to the same decision on
              // the next 15-minute tick until it's actually sent.
              const windowStartHour = followupConfig.janela_inicio_hora ?? DEFAULT_FOLLOWUP_AUTOMATICO.janela_inicio_hora;
              const windowEndHour = followupConfig.janela_fim_hora ?? DEFAULT_FOLLOWUP_AUTOMATICO.janela_fim_hora;
              if (!isWithinBusinessHours(new Date(), windowStartHour, windowEndHour)) continue;

              // Don't pile a followup message on top of an unrelated open task
              // that's already tracking next steps for this conversation — but
              // only before stage 1 has fired for THIS silence stretch (an old,
              // closed customer_unresponsive task from a previous stretch
              // shouldn't suppress this gate); stage 2 always continues the
              // one stage 1 created for this stretch. Exclude the conversation's
              // own customer_unresponsive task (existingTask) from this check —
              // it's this flow's own bookkeeping, not an unrelated task, and
              // treating it as a blocker made every conversation permanently
              // stop getting followups after its first tick.
              if (decision === "send_stage_1" && !stage1AlreadySent) {
                const otherOpenTask = await getOpenTaskByConversation(db, org.id, conversation.id);
                if (otherOpenTask && otherOpenTask.id !== existingTask?.id) continue;
              }

              // If a human already closed out the customer_unresponsive task
              // (decided not to re-contact this customer), don't let the
              // automated stage 2 message fire once the second window elapses.
              if (
                decision === "send_stage_2" &&
                existingTask &&
                !OPEN_TASK_STATUSES.includes(existingTask.status)
              ) {
                continue;
              }

              const stage = decision === "send_stage_1" ? 1 : 2;

              const lockValue = await acquireConversationLock(conversation.id);
              if (!lockValue) continue; // being handled by process-message right now — try again next tick

              try {
                // Re-validate state that could have changed while we were
                // waiting (up to 10s) for the lock: process-message.ts may
                // have just handled a real customer reply, or a human may
                // have just taken over this conversation.
                const fullConversation = await getConversationById(db, conversation.id);
                if (fullConversation.is_human_takeover) continue;

                // "Desativar IA permanentemente" (wa_contacts.ai_disabled) is
                // meant to stop every automated message to this contact, not
                // just normal replies — process-message.ts and evolution.ts
                // already gate on it, this worker never did. Without this,
                // a contact staff explicitly disabled the AI for could still
                // get an automatic re-engagement nudge from it.
                if (fullConversation.wa_contacts?.ai_disabled) continue;

                // Only act when there's exactly one open opportunity for
                // this contact — with more than one, which one applies to
                // this conversation is ambiguous, so fall back to today's
                // behavior rather than guessing (same principle as task
                // linking in Priority 5).
                const openOpportunities = await getOpenOpportunitiesByContact(db, org.id, conversation.contact_id);
                if (openOpportunities.length === 1) {
                  const gate = decideFollowupGate(openOpportunities[0], toISODateInTimeZone(new Date()));
                  if (gate === "skip_scheduled_callback") continue;
                  if (gate === "skip_pending_on_us") {
                    // The pendency is ours (team) or the bank's, not the
                    // customer's — an automatic nudge would wrongly cobrar
                    // them for something we haven't finished. Flag it
                    // internally instead of messaging the customer, reusing
                    // the same dedup pattern as runStalledNegotiationCheck
                    // above so a 15-minute re-tick doesn't spam duplicates.
                    const pendingOn = openOpportunities[0].waiting_on === "team" ? "nossa equipe" : "o banco/administradora";
                    await createTaskWithDedup(db, {
                      organization_id: org.id,
                      contact_id: conversation.contact_id,
                      conversation_id: conversation.id,
                      type: "stalled_negotiation",
                      description: `Follow-up automático pausado: oportunidade aguardando ${pendingOn}, não o cliente.`,
                      reason: "opportunities.waiting_on aponta pendência interna — não notificar o cliente automaticamente.",
                      priority: "high",
                      due_date: toISODateInTimeZone(new Date()),
                      created_by_type: "ai",
                      created_by_id: null,
                    });
                    continue;
                  }
                }

                const latestMessages = await getRecentMessages(db, conversation.id, 1);
                const latestMessage = latestMessages[0];
                if (!shouldConsiderAutomaticFollowup(latestMessage?.role ?? null, latestMessage?.metadata)) continue;

                const phone = fullConversation.wa_contacts?.phone;
                if (!phone) {
                  console.warn(
                    `Stale-conversation-followup: skipping conversation ${conversation.id} — no phone on wa_contacts`
                  );
                  continue;
                }

                const apiKey = await resolveApiKey(org.id, agent.provider);
                const history = await getRecentMessages(db, conversation.id, 20);
                const nudge = buildFollowupNudgeMessage({
                  conversationId: conversation.id,
                  organizationId: org.id,
                  stage,
                  hoursSilent,
                });

                const result = await runAgent({
                  agent,
                  messages: history,
                  currentMessage: nudge,
                  apiKey,
                  organizationId: org.id,
                  conversationId: conversation.id,
                  instanceId: fullConversation.evolution_instance_id,
                  phone,
                  contactId: conversation.contact_id,
                  contactName: fullConversation.wa_contacts?.name ?? null,
                });

                if (result.text.trim()) {
                  const responseMessage = await createMessage(db, {
                    conversation_id: conversation.id,
                    organization_id: org.id,
                    evolution_message_id: null,
                    role: "agent",
                    content: result.text,
                    media_url: null,
                    media_type: null,
                    metadata: {
                      source: "automatic_followup",
                      model: result.model,
                      input_tokens: result.inputTokens,
                      output_tokens: result.outputTokens,
                      cache_read_tokens: result.cacheReadTokens,
                      cache_write_tokens: result.cacheWriteTokens,
                      cache_status: result.cacheStatus,
                      latency_ms: result.latencyMs,
                      tool_calls: result.toolCalls,
                    },
                  });

                  await getSendMessageQueue().add("send-message", {
                    conversationId: conversation.id,
                    messageId: responseMessage.id,
                    instanceId: fullConversation.evolution_instance_id,
                    phone,
                    content: result.text,
                    organizationId: org.id,
                  });

                  // Every other send path in this codebase pairs createMessage
                  // with a last_message_at bump (process-message.ts,
                  // message.service.ts) — without it, this conversation never
                  // moves in any inbox view sorted by last_message_at and stays
                  // permanently inside getStaleWaitingConversations' cutoff
                  // filter, getting re-scanned every 15-minute tick forever.
                  await updateConversation(db, conversation.id, {
                    last_message_at: new Date().toISOString(),
                  });

                  sent++;
                }

                let taskId: string;

                if (stage === 1) {
                  // createTaskWithDedup keys off (contact_id, type), not
                  // conversation_id — if this same contact has an older open
                  // customer_unresponsive task tied to a DIFFERENT conversation,
                  // proceeding here would silently rewrite that other task's
                  // description to describe *this* conversation instead. Skip
                  // rather than corrupt someone else's task; the automated
                  // message above was already sent (that decision is keyed by
                  // conversation, correctly), only the task bookkeeping is
                  // skipped.
                  const contactOpenTask = await getOpenTaskByContactAndType(
                    db,
                    org.id,
                    conversation.contact_id,
                    "customer_unresponsive"
                  );
                  if (contactOpenTask && contactOpenTask.conversation_id !== conversation.id) {
                    continue;
                  }

                  const roundedHours = Math.round(hoursSilent);
                  const { task } = await createTaskWithDedup(db, {
                    organization_id: org.id,
                    contact_id: conversation.contact_id,
                    conversation_id: conversation.id,
                    type: "customer_unresponsive",
                    description: `Cliente parou de responder há mais de ${roundedHours}h — followup automático enviado.`,
                    reason: `Sem resposta há mais de ${roundedHours}h`,
                    priority: "high",
                    due_date: toISODateInTimeZone(new Date()),
                    created_by_type: "ai",
                    created_by_id: null,
                  });
                  taskId = task.id;
                } else {
                  // Stage 2 firing means the customer stayed silent through
                  // both nudges — likely a cold lead, not something to
                  // escalate to staff. Leave the stage-1 task exactly as it
                  // is (no urgent bump, no rewritten description); only log
                  // the event below, which is what stops decideFollowupStage
                  // from re-evaluating this conversation on every future tick.
                  taskId = existingTask!.id;
                }

                await addTaskEvent(db, {
                  task_id: taskId,
                  organization_id: org.id,
                  event_type: stage === 1 ? "auto_followup_stage_1" : "auto_followup_stage_2",
                  note: result.text.trim()
                    ? `Followup automático (tentativa ${stage}) enviado ao cliente.`
                    : `Followup automático (tentativa ${stage}): a IA avaliou o contexto e decidiu não enviar mensagem.`,
                  created_by_type: "ai",
                  created_by_id: null,
                });
              } finally {
                await releaseConversationLock(conversation.id, lockValue);
              }
            } catch (err) {
              console.error(
                `Stale-conversation-followup: error processing conversation ${conversation.id}:`,
                err
              );
              continue;
            }
          }
        }
      }

      if (sent > 0) {
        console.log(`Sent ${sent} automatic followup message(s)`);
      }
      if (created > 0) {
        console.log(`Created ${created} customer_unresponsive task(s) (baseline, no auto-followup)`);
      }
      if (stalledFlagged > 0) {
        console.log(`Flagged ${stalledFlagged} stalled_negotiation task(s) for priced deals gone quiet`);
      }
      if (liberaCredCreated > 0 || liberaCredEscalated > 0 || liberaCredSuggestedLost > 0) {
        console.log(
          `LiberaCred resumption: created ${liberaCredCreated}, escalated ${liberaCredEscalated}, suggested-lost ${liberaCredSuggestedLost}`
        );
      }
    }); },
    {
      connection: getRedisConnection(),
      concurrency: 1,
    }
  );

  const queue = getStaleConversationFollowupQueue();
  queue.upsertJobScheduler(
    "stale-conversation-followup-scheduler",
    { every: CHECK_INTERVAL_MS },
    { name: "check-stale-conversations" }
  );

  worker.on("failed", (job, err) => {
    console.error(`Stale-conversation-followup job ${job?.id} failed:`, err.message);
  });

  console.log("Stale-conversation-followup worker started (runs every 15 min)");
  return worker;
}
