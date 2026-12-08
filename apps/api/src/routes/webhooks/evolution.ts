import type { FastifyInstance } from "fastify";
import {
  evolutionWebhookPayloadSchema,
  identifyLeadOrigin,
  resolveGreetingFilterConfig,
  lidPairOf,
  isGreetingOrShortConfirmation,
  matchPendingOutboundMessage,
  shouldRunAiAfterHours,
  handoffStartedTakeover,
  matchAfterHoursEcho,
  isBusinessOpen,
  resolveBusinessCalendar,
} from "@aula-agente/shared";
import type { GreetingFilterConfig } from "@aula-agente/shared";
import {
  getAdminClient,
  resolveUnresponsiveTasksOnReply,
  getInstanceByInstanceId,
  updateConversation,
  getIgnoredContact,
  createHandoffEvent,
  getOrganizationById,
  getOpenHandoffEvent,
  markFirstHumanReply,
  findPendingOutboundMessages,
  findRecentAfterHoursAgentMessages,
  setMessageEvolutionId,
  stampMessageMetadata,
  applyMessageDeliveryStatus,
  mergeMessageMetadata,
  adoptLidContact,
  findPhoneByLid,
} from "@aula-agente/database";
import { CHAT_MEDIA_MAX_BYTES, evaluateMessageAge, parseDeclaredFileLength } from "@aula-agente/shared";
import { samePhoneNumber, shouldRefreshProfilePicture, isEvolutionStatusEvent, parseEvolutionStatusUpdate } from "@aula-agente/shared";
import { webhookVerifyMiddleware } from "../../middleware/webhook-verify.js";
import { ensureConversation } from "../../services/conversation.service.js";
import { saveMessage } from "../../services/message.service.js";
import { invalidateSalesWorkspaceCache } from "../../services/sales-workspace.service.js";
import { handleConversationTakeover } from "../../services/task.service.js";
import { enqueueProcessMessage, enqueueStoreCustomerAudio, enqueueStoreChatMedia, enqueueFetchProfilePicture } from "../../lib/queue.js";
import { trackFirstHumanMessage } from "../../services/lead-human-message.js";
import { syncWaitingOnAfterCustomerReply } from "../../services/waiting-on-sync.js";
import { recordLeadOrigin } from "../../services/lead-origin.service.js";
import { recordAdTouch } from "../../services/lead-ad-touch.service.js";
import { runWithTimeout } from "../../lib/with-timeout.js";
import { syncContactToCrm } from "../../integrations/crm-sync.js";
import { lidPhoneResolver } from "../../services/lid-phone-map.js";
import { REPLAY_TOKEN } from "../../lib/replay-token.js";
import { applyStaleMessageGuard, defaultStaleGuardDeps } from "../../services/stale-message-guard.js";

// A placeholder saved instead of real content for an ignored contact's
// message under retention_mode "minimal_record" — proves traffic still
// arrives without storing anything the contact actually said.
const IGNORED_CONTACT_PLACEHOLDER = "[mensagem de contato ignorado]";

// Echo race guard (see matchPendingOutboundMessage): how far back to look
// for one of OUR OWN outbound messages still waiting for its
// evolution_message_id backfill. Generous enough to cover normal network/
// worker latency, tight enough to not casually match an unrelated later
// message with the same text.
const PENDING_ECHO_MATCH_WINDOW_MS = 2 * 60 * 1000;

// Pure decision extracted for testing (see evolution.test.ts): a fromMe
// message only skips activating takeover when it's both the start of a new
// episode (isFirstTakeover) AND a configured greeting/short confirmation —
// a human already mid-conversation always keeps refreshing the timeout,
// regardless of what they type.
export function shouldSkipTakeoverForGreeting(
  content: string,
  isFirstTakeover: boolean,
  config: GreetingFilterConfig
): boolean {
  return isFirstTakeover && isGreetingOrShortConfirmation(content, config);
}

// Every path through this function must return non-empty content: it's
// stored as message text and later replayed verbatim into the Anthropic
// Messages API, which rejects the entire request if any message in the
// conversation has empty content — one empty-content row anywhere in the
// last 20 messages permanently blocks every future agent reply in that
// conversation (verified live against a real stuck conversation).
const UNSUPPORTED_MESSAGE_PLACEHOLDER = "[mensagem não suportada]";

// Emoji reactions and message-deletion events aren't customer content — they
// carry no text the agent should ever see. Left unfiltered, they'd fall
// through extractByType's default case to UNSUPPORTED_MESSAGE_PLACEHOLDER
// (a non-empty string, by design — see above) which the LLM then tries to
// respond to (confirmed live: a customer reacting with an emoji got "não
// consegui abrir esse arquivo" back). Checked before saving or enqueueing,
// same as the group-message check.
const NON_CONTENT_MESSAGE_TYPES = new Set(["reactionMessage", "protocolMessage"]);

// Cabeçalho interno usado só pela recuperação de mensagens perdidas
// (routes/admin/recover-messages.ts): pede que created_at guarde o horário
// ORIGINAL da mensagem (messageTimestamp, em segundos) em vez de "agora".
// Só é respeitado com o token aleatório do processo (REPLAY_TOKEN) E com
// WEBHOOK_SECRET configurado; sem isso o comportamento é o de sempre.
// Metadados da mensagem de cliente: duração do áudio e o instante ORIGINAL do WhatsApp (wa_original_at), preservado para a proteção contra
// mensagem atrasada no worker (fila lenta, retry, varredor): created_at é a hora em que a mensagem CHEGOU, não a em que foi escrita.
export function contactMessageMetadata(durationSeconds: number | undefined, messageTimestamp: unknown): Record<string, unknown> | undefined {
  const age = evaluateMessageAge({ messageTimestamp, now: new Date(), thresholdMinutes: 0 });
  const meta: Record<string, unknown> = {
    ...(durationSeconds !== undefined ? { duration_seconds: durationSeconds } : {}),
    ...(age.originalAtIso ? { wa_original_at: age.originalAtIso } : {}),
  };
  return Object.keys(meta).length ? meta : undefined;
}

export const REPLAY_TIMESTAMP_HEADER = "x-replay-original-timestamp";
// Repasse interno da rota /webhooks/uazapi (evento já autenticado e traduzido). Só vale com o token aleatório do processo.
export const PROVIDER_RELAY_HEADER = "x-provider-relay";
export function isProviderRelay(headers: Record<string, unknown>): boolean {
  return headers[PROVIDER_RELAY_HEADER] === REPLAY_TOKEN;
}
// Cada instância tem UM provedor ativo (evolution_instances.provider; ausente = "evolution"). Eventos do outro provedor são ignorados:
// com os dois aparelhos conectados no mesmo número, isso evita gravar a mesma mensagem duas vezes e acionar a IA duas vezes.
function eventFromActiveProvider(instance: { provider?: string | null }, headers: Record<string, unknown>): boolean {
  const active = instance.provider === "uazapi" ? "uazapi" : "evolution";
  return active === (isProviderRelay(headers) ? "uazapi" : "evolution");
}
// Modo "só gravar" da recuperação: grava a mensagem (com o horário original) mas NÃO a encaminha à IA. Usado para clientes
// que já foram respondidos (pelo celular da loja ou pela IA) depois da mensagem perdida. Mesmas exigências do cabeçalho acima.
// Limite de tempo do registro do anúncio no webhook (consulta + gravação). Mutável só para os testes.
export const AD_TOUCH_TIMEOUT_MS = 2000;
export const adTouchConfig = { timeoutMs: AD_TOUCH_TIMEOUT_MS };

export const REPLAY_SAVE_ONLY_HEADER = "x-replay-save-only";

export function isReplaySaveOnly(headers: Record<string, unknown>): boolean {
  return !!process.env.WEBHOOK_SECRET && headers[REPLAY_SAVE_ONLY_HEADER] === REPLAY_TOKEN;
}

export function resolveReplayCreatedAt(
  headers: Record<string, unknown>,
  messageTimestamp: number | undefined,
  now: number = Date.now()
): string | undefined {
  if (!process.env.WEBHOOK_SECRET) return undefined;
  if (headers[REPLAY_TIMESTAMP_HEADER] !== REPLAY_TOKEN) return undefined;
  if (typeof messageTimestamp !== "number" || !Number.isFinite(messageTimestamp) || messageTimestamp <= 0) return undefined;
  const ms = messageTimestamp * 1000;
  if (ms > now) return undefined; // nunca no futuro
  return new Date(ms).toISOString();
}

// Teto para as marcas no caminho quente: uma chamada pendurada ao banco nunca atrasa o enfileiramento.
export const STAMP_TIMEOUT_MS = 2000;
const internalPhoneCache = new Map<string, { at: number; phones: string[] }>();
export function resetInternalPhoneCache() { internalPhoneCache.clear(); }
const digitsOf = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") : "");
export const samePhone = samePhoneNumber;
async function isInternalNotificationPhone(organizationId: string, phone: string, log: { error(o: unknown, m: string): void }): Promise<boolean> {
  try {
    let entry = internalPhoneCache.get(organizationId);
    if (!entry || Date.now() - entry.at > 60_000) {
      const org = await getOrganizationById(getAdminClient(), organizationId);
      const s = (org?.settings ?? {}) as { health_alert_phone?: string | null; handoff_notification_phone?: string | null };
      entry = { at: Date.now(), phones: [s.health_alert_phone, s.handoff_notification_phone].map(digitsOf).filter(Boolean) };
      internalPhoneCache.set(organizationId, entry);
    }
    return entry.phones.some((p) => samePhone(p, phone));
  } catch (err) {
    log.error({ err, organizationId }, "Failed to check internal notification phones — processing normally");
    return false;
  }
}

export function isNonContentMessageType(messageType: string): boolean {
  return NON_CONTENT_MESSAGE_TYPES.has(messageType);
}

// Click-to-WhatsApp ads (Meta/Instagram) attach the ad's title and body as
// data.contextInfo.externalAdReply — a sibling of data.message, not nested
// inside it. WhatsApp's own pre-filled greeting for the customer ("Oi! Vim
// do anúncio do Libera Cred!") lives here too, but the text the customer
// actually sends is often a generic fallback like "Olá! Posso ter mais
// informações sobre isso?" — "isso" meaning nothing without this context.
// Verified against a real webhook delivery via Evolution's own
// /chat/findMessages endpoint. Without this, the agent has no way to know
// which product the customer is even asking about.
function extractAdContextPrefix(data: Record<string, unknown>): string {
  const contextInfo = data.contextInfo as Record<string, unknown> | undefined;
  const externalAdReply = contextInfo?.externalAdReply as Record<string, unknown> | undefined;
  if (!externalAdReply) return "";

  const title = externalAdReply.title as string | undefined;
  const body = externalAdReply.body as string | undefined;
  if (!title && !body) return "";

  const details = [title, body].filter(Boolean).join(" — ");
  return `[Cliente veio de um anúncio: ${details}]\n`;
}

function extractByType(
  message: Record<string, unknown> | undefined,
  messageType: string
): { content: string; mediaType: string | null; durationSeconds?: number } {
  if (!message) return { content: UNSUPPORTED_MESSAGE_PLACEHOLDER, mediaType: null };

  switch (messageType) {
    case "conversation":
      return { content: (message.conversation as string) || UNSUPPORTED_MESSAGE_PLACEHOLDER, mediaType: null };
    case "imageMessage":
      return {
        content: (message.imageMessage as Record<string, string>)?.caption || "[imagem]",
        mediaType: "image",
      };
    case "audioMessage": {
      const audio = message.audioMessage as Record<string, unknown> | undefined;
      const seconds = typeof audio?.seconds === "number" ? audio.seconds : undefined;
      return { content: "[audio]", mediaType: "audio", durationSeconds: seconds };
    }
    case "videoMessage":
      return {
        content: (message.videoMessage as Record<string, string>)?.caption || "[video]",
        mediaType: "video",
      };
    case "documentMessage":
      return {
        content: (message.documentMessage as Record<string, string>)?.fileName || "[documento]",
        mediaType: "document",
      };
    case "documentWithCaptionMessage": {
      // Documento enviado COM legenda chega embrulhado pelo Baileys.
      const inner = (message.documentWithCaptionMessage as { message?: { documentMessage?: Record<string, string> } } | undefined)
        ?.message?.documentMessage;
      return {
        content: inner?.caption || inner?.fileName || "[documento]",
        mediaType: "document",
      };
    }
    case "stickerMessage":
      return { content: "[sticker]", mediaType: "sticker" };
    case "locationMessage": {
      const loc = message.locationMessage as Record<string, number> | undefined;
      return {
        content: `[location: ${loc?.degreesLatitude}, ${loc?.degreesLongitude}]`,
        mediaType: "location",
      };
    }
    default:
      return { content: UNSUPPORTED_MESSAGE_PLACEHOLDER, mediaType: null };
  }
}

function extractDeclaredMedia(
  message: Record<string, unknown> | undefined,
  messageType: string
): { sizeBytes: number | null; fileName?: string; mimeType?: string } {
  const wrapped = (message?.documentWithCaptionMessage as { message?: { documentMessage?: unknown } } | undefined)?.message?.documentMessage;
  const node = (messageType === "documentWithCaptionMessage" ? wrapped : message?.[messageType]) as Record<string, unknown> | undefined;
  if (!node || typeof node !== "object") return { sizeBytes: null };
  return {
    sizeBytes: parseDeclaredFileLength(node.fileLength),
    ...(typeof node.fileName === "string" && node.fileName ? { fileName: node.fileName } : {}),
    ...(typeof node.mimetype === "string" && node.mimetype ? { mimeType: node.mimetype } : {}),
  };
}

export function extractMessageContent(data: Record<string, unknown>): { content: string; mediaType: string | null; durationSeconds?: number } {
  const message = data.message as Record<string, unknown> | undefined;
  const messageType = data.messageType as string;

  const extracted = extractByType(message, messageType);
  const adPrefix = extractAdContextPrefix(data);
  return adPrefix ? { ...extracted, content: `${adPrefix}${extracted.content}` } : extracted;
}

export const isSystemJid = (jid: string) => jid === "0@s.whatsapp.net";

// Esperas entre tentativas quando o aviso de entrega/leitura chega antes do id da mensagem.
export const STATUS_RETRY_DELAYS_MS = [1500, 4000, 10000];

const AFTER_HOURS_ECHO_WINDOW_MS = 15 * 60 * 1000;

export default async function evolutionWebhookRoutes(app: FastifyInstance) {
  app.post("/webhooks/evolution", {
    preHandler: [webhookVerifyMiddleware],
    handler: async (request, reply) => {
      // Status de entrega/leitura de mensagens nossas (✓✓). Best-effort: nunca devolve erro
      // ao Evolution nem passa pelo fluxo de mensagem recebida.
      if (isEvolutionStatusEvent(request.body)) {
        const update = parseEvolutionStatusUpdate(request.body);
        if (!update) return reply.status(200).send({ ok: true, skipped: "status_not_applicable" });
        // O aviso pode chegar antes de o evolution_message_id ser gravado (o worker/eco grava
        // depois do envio): se a mensagem ainda não existe, tenta de novo em segundo plano.
        const log = request.log;
        const headers = request.headers as Record<string, unknown>;
        void (async () => {
          try {
            const instance = await getInstanceByInstanceId(getAdminClient(), update.instance);
            if (!eventFromActiveProvider(instance, headers)) return;
            for (let attempt = 0; attempt <= STATUS_RETRY_DELAYS_MS.length; attempt++) {
              const found = await applyMessageDeliveryStatus(getAdminClient(), {
                organizationId: instance.organization_id,
                evolutionMessageId: update.messageId,
                status: update.status,
              });
              if (found || attempt === STATUS_RETRY_DELAYS_MS.length) return;
              await new Promise((r) => setTimeout(r, STATUS_RETRY_DELAYS_MS[attempt]));
            }
          } catch (err) {
            log.warn({ err, instance: update.instance }, "Failed to record message delivery status");
          }
        })();
        return reply.status(200).send({ ok: true, status: update.status });
      }

      const parseResult = evolutionWebhookPayloadSchema.safeParse(request.body);

      if (!parseResult.success) {
        request.log.warn({ errors: parseResult.error.issues }, "Invalid webhook payload");
        return reply.status(400).send({ error: "Invalid payload" });
      }

      const payload = parseResult.data;
      const replayCreatedAt = resolveReplayCreatedAt(request.headers, payload.data.messageTimestamp);

      // Ignore group messages — this agent only handles direct conversations
      if (payload.data.key.remoteJid.endsWith("@g.us")) {
        return reply.status(200).send({ ok: true, skipped: "group_message" });
      }

      // Notificação de sistema do WhatsApp Business ("0@s.whatsapp.net"): não é um cliente.
      if (isSystemJid(payload.data.key.remoteJid)) {
        return reply.status(200).send({ ok: true, skipped: "system_message" });
      }

      if (isNonContentMessageType(payload.data.messageType)) {
        return reply.status(200).send({ ok: true, skipped: "non_content_message_type" });
      }

      const instanceId = payload.instance;
      const evolutionMessageId = payload.data.key.id;
      // For a fromMe delivery (human replying directly from the connected
      // phone), pushName is the connected WhatsApp account's own profile
      // name, not the customer's — passing it through here overwrote the
      // customer's real contact name with the attendant's own name on
      // every manual reply. null is safe: upsertContact already falls
      // back to whatever name is already on file when name is null.
      const contactName = payload.data.key.fromMe ? null : payload.data.pushName || null;

      // Look up instance
      let instance;
      try {
        instance = await getInstanceByInstanceId(getAdminClient(), instanceId);
      } catch {
        request.log.warn({ instanceId }, "Unknown Evolution instance");
        return reply.status(200).send({ ok: true, skipped: "unknown_instance" });
      }

      if (!eventFromActiveProvider(instance, request.headers as Record<string, unknown>)) {
        return reply.status(200).send({ ok: true, skipped: "inactive_provider" });
      }

      // Check if instance has an active agent
      if (!instance.active_agent_id) {
        request.log.warn({ instanceId }, "Instance has no active agent");
        return reply.status(200).send({ ok: true, skipped: "no_agent" });
      }

      const organizationId = instance.organization_id;
      const agentId = instance.active_agent_id;

      // Contatos @lid: usa o número real de remoteJidAlt; sem alt, o mapa lid -> telefone (cache + Evolution).
      // Nunca lança: na falha segue com o remoteJid (ver resolveEvolutionPhone).
      let phone = await lidPhoneResolver.resolve(payload.data.key, instance.instance_name, instance.phone_number);
      // Configurações da organização, lidas no máximo uma vez e só quando o @lid precisa delas.
      let orgSettingsMemo: Promise<{ lid_auto_merge_enabled?: boolean }> | null = null;
      const orgSettings = () => (orgSettingsMemo ??= getOrganizationById(getAdminClient(), organizationId).then((o) => o.settings ?? {}));
      // @lid já juntado que volta sem o número junto: usa o contato que guardou o @lid (não cria outro contato @lid). Nunca lança.
      if (phone.endsWith("@lid")) {
        try {
          if ((await orgSettings()).lid_auto_merge_enabled === true) phone = (await findPhoneByLid(getAdminClient(), organizationId, phone)) ?? phone;
        } catch (err) {
          request.log.error({ err, organizationId }, "Failed to look up phone by @lid — processing normally");
        }
      }

      // Contatos ignorados (Fase 1): a number the organization explicitly
      // told the system to ignore — e.g. a third party's own WhatsApp bot
      // that ended up being messaged from the connected number and got
      // mistaken for a lead (see docs/diagnostico-fase0.md, seção 1.1).
      // Checked before anything is written, for both directions of traffic.
      // Fails open (treated as "not ignored") on any lookup error — e.g. the
      // migration for organization_ignored_contacts not deployed yet must
      // never take down message processing for every other contact.
      let ignoredContact: Awaited<ReturnType<typeof getIgnoredContact>> = null;
      // Eco dos avisos internos (alerta de saúde / notificação de handoff) que a própria instância enviou: tratado como contato
      // ignorado "no_store" (não vira contato, conversa nem takeover).
      // Só o eco SAÍDO (fromMe) para esses telefones: mensagens que o dono ou um lead mandam desses números seguem o fluxo normal.
      if (payload.data.key.fromMe && await isInternalNotificationPhone(organizationId, phone, request.log)) {
        request.log.info({ organizationId, reason: "internal_notification_echo", last4: phone.replace(/\D/g, "").slice(-4) }, "internal notification echo ignored");
        return reply.status(200).send({ ok: true, skipped: "ignored_contact" });
      }
      try {
        ignoredContact = await getIgnoredContact(getAdminClient(), organizationId, phone);
      } catch (err) {
        request.log.error({ err, organizationId }, "Failed to check ignored contacts — processing normally");
      }
      if (ignoredContact && ignoredContact.retention_mode === "no_store") {
        return reply.status(200).send({ ok: true, skipped: "ignored_contact" });
      }

      // Contato @lid antigo que reaparece com o número real (par do próprio WhatsApp): o @lid assume o número (ou é juntado ao
      // contato real) ANTES de achar a conversa, para o cliente continuar com o mesmo vendedor e histórico. Nunca lança.
      const lidPair = lidPairOf(payload.data.key, phone, instance.phone_number);
      if (lidPair) {
        try {
          if ((await orgSettings()).lid_auto_merge_enabled === true) {
            const result = await adoptLidContact(getAdminClient(), organizationId, lidPair.lid, lidPair.phone);
            if (result !== "none") request.log.info({ event: "lid_contact_adopted", organizationId, result, last4: lidPair.phone.slice(-4) }, "lid contact adopted");
          }
        } catch (err) {
          request.log.error({ err, organizationId }, "Failed to adopt @lid contact — processing normally");
        }
      }

      // Ensure conversation exists
      const { conversation, contact, isNew } = await ensureConversation({
        organizationId,
        agentId,
        instanceId: instance.id,
        phone,
        contactName,
        contactPhotoUrl: null,
      });

      // Extract message content
      const extracted = extractMessageContent(payload.data as Record<string, unknown>);
      // retention_mode "minimal_record": keep a row proving traffic arrived,
      // but never the real content, and never touch takeover/tasks/AI below.
      const isIgnoredMinimalRecord = ignoredContact?.retention_mode === "minimal_record";
      const content = isIgnoredMinimalRecord ? IGNORED_CONTACT_PLACEHOLDER : extracted.content;
      const mediaType = isIgnoredMinimalRecord ? null : extracted.mediaType;
      const durationSeconds = isIgnoredMinimalRecord ? undefined : extracted.durationSeconds;

      if (!payload.data.key.fromMe && !isIgnoredMinimalRecord) {
        const context = payload.data.contextInfo;
        const message = payload.data.message as Record<string, unknown> | null | undefined;
        const nested = message?.extendedTextMessage as { contextInfo?: { externalAdReply?: Record<string, unknown> } } | undefined;
        const ad = context?.externalAdReply ?? nested?.contextInfo?.externalAdReply;
        const origin = identifyLeadOrigin({ text: extracted.content, ad });
        try {
          await recordLeadOrigin(getAdminClient(), organizationId, contact.id, origin);
        } catch (err) {
          request.log.error({ err, contactId: contact.id }, "Failed to record lead origin");
        }
        // Origem estruturada por anúncio (tabela lead_ad_touches). Melhor esforço com limite de tempo para a operação COMPLETA
        // (consulta + gravação): demora ou falha nunca atrasam além do limite nem impedem salvar a mensagem e acionar a IA.
        // O timeout fica no log (event "ad_touch_timeout") para identificar atribuições possivelmente perdidas.
        if (ad) {
          const ts = payload.data.messageTimestamp;
          const outcome = await runWithTimeout((signal) => recordAdTouch(getAdminClient(), {
            organizationId, contactId: contact.id, conversationId: conversation.id, evolutionMessageId: payload.data.key.id,
            touchedAt: typeof ts === "number" && Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date(),
            ad, signal,
          }), adTouchConfig.timeoutMs);
          if (outcome.status === "timeout") {
            request.log.warn(
              { event: "ad_touch_timeout", organizationId, contactId: contact.id, evolutionMessageId: payload.data.key.id, timeoutMs: adTouchConfig.timeoutMs },
              "Ad touch recording timed out; attribution for this message may be lost"
            );
          } else if (outcome.status === "error") {
            request.log.error({ err: (outcome.error as { message?: string })?.message, contactId: contact.id }, "Failed to record ad touch");
          }
        }
      }

      if (payload.data.key.fromMe) {
        const db = getAdminClient();

        // Echo race guard: this fromMe echo might be OUR OWN outbound
        // message (Helena's own reply, a manual panel send, or a Task
        // follow-up) arriving before the send-message worker backfilled its
        // real evolution_message_id — in which case messageExistsByEvolutionId
        // inside saveMessage below can't recognize it yet. Match it here by
        // conversation + content/media_type within a short recent window
        // instead, so it's treated as already-recorded (skip everything,
        // same as an exact id match) rather than a brand-new human-initiated
        // message that would wrongly re-activate takeover or duplicate the row.
        if (!isIgnoredMinimalRecord) {
          const sinceISO = new Date(Date.now() - PENDING_ECHO_MATCH_WINDOW_MS).toISOString();
          const pendingCandidates = await findPendingOutboundMessages(db, conversation.id, sinceISO);
          const matched = matchPendingOutboundMessage(pendingCandidates, { mediaType, content });
          if (matched) {
            await setMessageEvolutionId(db, matched.id, evolutionMessageId);
            return reply.status(200).send({ ok: true, skipped: "duplicate", messageId: matched.id });
          }
        }

        // Modo noite: the AI keeps replying under takeover, so its own echo
        // must never look like a human reply. Fallback match against recent
        // after_hours_pending agent messages (whitespace-normalized text, 15
        // min window), independent of evolution_message_id / backfill timing.
        if (!isIgnoredMinimalRecord && conversation.is_human_takeover) {
          try {
            const sinceISO = new Date(Date.now() - AFTER_HOURS_ECHO_WINDOW_MS).toISOString();
            const nightReplies = await findRecentAfterHoursAgentMessages(db, conversation.id, sinceISO);
            const nightMatch = matchAfterHoursEcho(nightReplies, { mediaType, content });
            if (nightMatch) {
              return reply.status(200).send({ ok: true, skipped: "duplicate", messageId: nightMatch.id });
            }
          } catch (err) {
            request.log.error({ err, conversationId: conversation.id }, "Failed to check after-hours echo fallback");
          }
        }

        // A human replied directly from the connected phone or WhatsApp Web
        // (not through our inbox) — record it and take the conversation
        // over exactly like a manual inbox reply does, so the agent stops
        // auto-replying to the same customer. We don't know which dashboard
        // user sent it (there's no dashboard session here), so assigned_to
        // stays unset — it can still be assigned manually afterward.
        const humanMessage = await saveMessage({
          conversationId: conversation.id,
          organizationId,
          evolutionMessageId,
          role: "human_agent",
          content,
          mediaType: mediaType as any,
          metadata: durationSeconds !== undefined ? { duration_seconds: durationSeconds } : undefined,
          createdAt: replayCreatedAt,
        });
        invalidateSalesWorkspaceCache(organizationId); // o funil (realtime) não deve reler a mensagem antiga do cache

        if (!humanMessage) {
          return reply.status(200).send({ ok: true, skipped: "duplicate" });
        }

        const isFirstTakeover = !conversation.is_human_takeover;

        // A message to/from an ignored contact never activates takeover or
        // touches tasks, regardless of content — same reasoning as no_store,
        // just with the row kept for retention_mode "minimal_record".
        if (isIgnoredMinimalRecord) {
          return reply.status(200).send({ ok: true, messageId: humanMessage.id, source: "fromMe" });
        }

        // Áudio que o vendedor mandou pelo celular / WhatsApp Web: guarda no Storage
        // privado para aparecer o player no CRM. Best-effort, como o do cliente.
        if (mediaType === "audio") {
          try {
            await enqueueStoreCustomerAudio({
              messageId: humanMessage.id,
              conversationId: conversation.id,
              organizationId,
            });
          } catch (err) {
            request.log.error({ err, messageId: humanMessage.id }, "Failed to enqueue phone audio capture");
          }
        }

        // Fase 1 (handoff explícito): a short greeting/confirmation
        // ("Bom dia") that starts a NEW episode does not activate takeover —
        // it's saved and sent to the model like any human_agent message
        // (see the "Notas operacionais" section of the compiled prompt),
        // but doesn't silence the AI for the rest of the conversation. Once
        // a real takeover is already active, any fromMe message keeps
        // refreshing the timeout as before, regardless of content.
        const org = await getOrganizationById(db, organizationId);
        const greetingFilterConfig = resolveGreetingFilterConfig(org.settings);
        const skipTakeover = shouldSkipTakeoverForGreeting(content, isFirstTakeover, greetingFilterConfig);

        // Aceite do lead (distribuição): a saudação curta nunca assume, mesmo com o takeover já ativo — o requestHuman
        // sempre liga o takeover antes, então isFirstTakeover não serve aqui. O takeover acima segue como antes.
        await trackFirstHumanMessage(db, {
          organizationId,
          conversationId: conversation.id,
          role: "human_agent",
          source: "phone_echo",
          metadata: null,
          greetingFiltered: isGreetingOrShortConfirmation(content, greetingFilterConfig),
        });

        if (skipTakeover) {
          try {
            await createHandoffEvent(db, {
              organization_id: organizationId,
              conversation_id: conversation.id,
              trigger_type: "fromMe_greeting_filtered",
              criado_por: "humano",
            });
          } catch (err) {
            request.log.error({ err, conversationId: conversation.id }, "Failed to record fromMe_greeting_filtered handoff event");
          }
        } else {
          // Always refresh human_takeover_at, even if already in takeover —
          // the auto-expiry timer (HUMAN_TAKEOVER_TIMEOUT_MS) counts from this
          // timestamp, so leaving it frozen at the first reply let the agent
          // resume mid-conversation after 30 minutes even while the human was
          // still actively replying every few minutes.
          await updateConversation(db, conversation.id, {
            is_human_takeover: true,
            human_takeover_at: new Date().toISOString(),
          });

          // Same reasoning as messages/send.ts: a human replying (even
          // directly from their phone) means they're now handling whatever
          // this conversation's open task was tracking — reassign it, don't
          // close it out. No dashboard user to attribute it to here, so
          // actorId is null.
          if (isFirstTakeover) {
            try {
              await handleConversationTakeover(db, organizationId, conversation.id, null);
            } catch (err) {
              request.log.error({ err, conversationId: conversation.id }, "Failed to reassign task on fromMe takeover");
            }
            try {
              await createHandoffEvent(db, {
                organization_id: organizationId,
                conversation_id: conversation.id,
                trigger_type: "fromMe_real",
                criado_por: "humano",
              });
            } catch (err) {
              request.log.error({ err, conversationId: conversation.id }, "Failed to record fromMe_real handoff event");
            }
          }

          // If this reply answers an AI-initiated handoff (requestHuman)
          // still waiting, close the loop for the "tempo até a primeira
          // resposta" metric (Fase 4) — regardless of isFirstTakeover, since
          // requestHuman already set is_human_takeover=true before the
          // human's own first reply arrives here.
          try {
            const openHandoff = await getOpenHandoffEvent(db, conversation.id);
            if (openHandoff) {
              await markFirstHumanReply(db, openHandoff.id, new Date().toISOString());
            }
          } catch (err) {
            request.log.error({ err, conversationId: conversation.id }, "Failed to mark first human reply");
          }
        }

        if (isNew) {
          await syncContactToCrm(contact);
        }

        return reply.status(200).send({ ok: true, messageId: humanMessage.id, source: "fromMe" });
      }

      // Save message (with idempotency)
      const message = await saveMessage({
        conversationId: conversation.id,
        organizationId,
        evolutionMessageId,
        role: "contact",
        content,
        mediaType: mediaType as any,
        metadata: contactMessageMetadata(durationSeconds, payload.data.messageTimestamp),
        createdAt: replayCreatedAt,
      });

      // If message was already processed (duplicate webhook), skip
      if (!message) {
        return reply.status(200).send({ ok: true, skipped: "duplicate" });
      }
      invalidateSalesWorkspaceCache(organizationId); // o funil (realtime) não deve reler a mensagem antiga do cache

      // Ignored contact (retention_mode "minimal_record"): row kept, but
      // never enqueued for the AI and never synced to the CRM.
      if (isIgnoredMinimalRecord) {
        return reply.status(200).send({ ok: true, messageId: message.id, skipped: "ignored_contact" });
      }

      // Guarda o áudio do cliente no Storage privado (player das conversas).
      // Independe da IA e do atendimento humano — por isso fica ANTES dos
      // retornos de takeover / ai_disabled. Best-effort: falha ao enfileirar
      // nunca derruba o recebimento da mensagem nem o fluxo da IA.
      if (mediaType === "audio") {
        try {
          await enqueueStoreCustomerAudio({
            messageId: message.id,
            conversationId: conversation.id,
            organizationId,
          });
        } catch (err) {
          request.log.error({ err, messageId: message.id }, "Failed to enqueue customer audio capture");
        }
      }

      // Imagem/vídeo/documento do cliente: baixa e guarda no Storage privado
      // (visualização nas conversas). Mesmas regras do áudio: depois do retorno
      // de contato ignorado e da dedupe, independe de takeover/IA, best-effort.
      if (mediaType === "image" || mediaType === "video" || mediaType === "document") {
        // O schema zod descarta campos desconhecidos (fileLength etc.): lê do corpo bruto.
        const rawData = (request.body as { data?: { message?: Record<string, unknown>; messageType?: string } } | undefined)?.data;
        const declared = extractDeclaredMedia(rawData?.message, String(rawData?.messageType ?? ""));
        if (declared.sizeBytes !== null && declared.sizeBytes > CHAT_MEDIA_MAX_BYTES[mediaType]) {
          // Tamanho anunciado acima do limite: nem baixa (evita montar centenas de MB em base64).
          try {
            await mergeMessageMetadata(getAdminClient(), message.id, {
              media: {
                status: "too_large",
                size_bytes: declared.sizeBytes,
                ...(declared.fileName ? { file_name: declared.fileName } : {}),
                ...(declared.mimeType ? { mime_type: declared.mimeType } : {}),
              },
            });
          } catch (err) {
            request.log.error({ err, messageId: message.id }, "Failed to mark oversized customer media");
          }
        } else {
          try {
            await enqueueStoreChatMedia({
              messageId: message.id,
              conversationId: conversation.id,
              organizationId,
            });
          } catch (err) {
            request.log.error({ err, messageId: message.id }, "Failed to enqueue customer media capture");
            // Sem fila não há nova tentativa automática: deixa o botão "Tentar de novo" disponível.
            try {
              await mergeMessageMetadata(getAdminClient(), message.id, { media: { status: "failed" } });
            } catch (markErr) {
              request.log.error({ err: markErr, messageId: message.id }, "Failed to mark media capture as failed");
            }
          }
        }
      }

      // Foto de perfil do cliente (avatar das conversas). Best-effort: só para
      // mensagens do cliente, e shouldRefreshProfilePicture barra telefones
      // @lid/não numéricos e buscas recentes. Sem a chave profile_picture_checked_at
      // no contato (migration ainda não rodada) não enfileira: evita chamadas inúteis.
      if (message.role === "contact" && "profile_picture_checked_at" in contact) {
        try {
          const pictureContact = {
            phone: contact.phone,
            profile_picture_path: contact.profile_picture_path ?? null,
            profile_picture_checked_at: contact.profile_picture_checked_at ?? null,
          };
          if (shouldRefreshProfilePicture(pictureContact)) {
            await enqueueFetchProfilePicture({
              contactId: contact.id,
              organizationId,
              instanceId: instance.id,
              phone: contact.phone,
            });
          }
        } catch (err) {
          request.log.error({ err, contactId: contact.id }, "Failed to enqueue profile picture fetch");
        }
      }

      // Independent of AI execution: a real customer reply resolves prior silence.
      try {
        await resolveUnresponsiveTasksOnReply(getAdminClient(), {
          organizationId, contactId: contact.id, conversationId: conversation.id,
          role: message.role, createdAt: message.created_at, messageId: message.id,
        });
      } catch (err) {
        request.log.error({ err, conversationId: conversation.id }, "Failed to resolve unresponsive tasks after customer reply");
      }
      // "Aguardando cliente" posto pela regra de sincronização volta para a equipe quando o cliente responde (flag-gated; nunca lança).
      await syncWaitingOnAfterCustomerReply(getAdminClient(), { organizationId, contactId: contact.id, role: message.role, content: message.content ?? null });

      // "Modo noite": takeover that came from the AI's own requestHuman, still
      // unanswered by a human, while the store is closed -> the AI keeps
      // answering (flag-gated, default off). The takeover/handoff rows stay
      // untouched; the worker revalidates and tells the runtime via the job
      // signal. Any lookup failure fails closed (stays silent, as before).
      let afterHoursPending = false;
      if (conversation.is_human_takeover && !contact.ai_disabled) {
        try {
          const db = getAdminClient();
          const org = await getOrganizationById(db, organizationId);
          if (org.settings?.ai_after_hours_pending_enabled === true) {
            const openHandoff = await getOpenHandoffEvent(db, conversation.id);
            afterHoursPending = shouldRunAiAfterHours({
              isHumanTakeover: true,
              hasOpenRequestHumanHandoff: !!openHandoff,
              takeoverOriginatedFromHandoff: handoffStartedTakeover(openHandoff?.handed_at, conversation.human_takeover_at),
              businessOpen: isBusinessOpen(new Date(), resolveBusinessCalendar(org.settings?.business_calendar)),
              aiDisabled: false,
              flagEnabled: true,
            });
          }
        } catch (err) {
          request.log.error({ err, conversationId: conversation.id }, "Failed to evaluate after-hours AI mode");
        }
      }

      // If human takeover is active, don't enqueue for LLM processing
      if (conversation.is_human_takeover && !afterHoursPending) {
        return reply.status(200).send({ ok: true, skipped: "human_takeover" });
      }

      // Contact has AI permanently disabled ("Desativar IA permanentemente"
      // in the inbox) — never enqueue for LLM processing, regardless of
      // takeover state.
      if (contact.ai_disabled) {
        return reply.status(200).send({ ok: true, skipped: "ai_disabled" });
      }

      // Recuperação em modo "só gravar": a mensagem já está no CRM; não vai para a IA.
      if (isReplaySaveOnly(request.headers)) {
        return reply.status(200).send({ ok: true, messageId: message.id, skipped: "saved_only" });
      }

      // Proteção contra mensagem atrasada (settings.stale_message_guard_mode: off | shadow | on). A mensagem JÁ está gravada acima (sem perda,
      // sem duplicata); em "on" a IA não responde a mensagem velha e a conversa passa para atendimento humano. Nunca bloqueia por falha.
      const staleDecision = await applyStaleMessageGuard(defaultStaleGuardDeps(request.log), {
        organizationId, conversation, messageId: message.id, messageTimestamp: payload.data.messageTimestamp, isReplay: replayCreatedAt !== undefined,
      });
      if (staleDecision.action === "hold") {
        if (isNew) await syncContactToCrm(contact);
        return reply.status(200).send({ ok: true, messageId: message.id, skipped: "stale_message" });
      }

      // Marca ANTES de enfileirar que o webhook encaminhou esta mensagem à IA (a varredura de cliente sem resposta só
      // reenvia mensagens com esta marca). Falha na marca nunca impede o atendimento.
      if (!afterHoursPending) {
        try {
          await Promise.race([
            stampMessageMetadata(getAdminClient(), message.id, { ai_routed_at: new Date().toISOString() }),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error("stamp timeout")), STAMP_TIMEOUT_MS).unref?.()),
          ]);
        } catch (err) {
          request.log.error({ err, messageId: message.id }, "Failed to stamp ai_routed_at");
        }
      }

      // Enqueue for LLM processing
      await enqueueProcessMessage({
        conversationId: conversation.id,
        messageId: message.id,
        agentId,
        organizationId,
        ...(afterHoursPending ? { afterHoursPending: true } : {}),
      });

      // Best-effort: mirror brand-new contacts into the CRM. Never blocks
      // or fails the webhook — errors are swallowed inside syncContactToCrm.
      if (isNew) {
        await syncContactToCrm(contact);
      }

      return reply.status(200).send({ ok: true, messageId: message.id });
    },
  });
}
