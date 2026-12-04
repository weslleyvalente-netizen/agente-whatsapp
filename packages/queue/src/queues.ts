import { Queue } from "bullmq";
import { QUEUE_NAMES } from "@aula-agente/shared";
import { getRedisConnection } from "./connection.js";
import type {
  ProcessMessageJobData,
  SendMessageJobData,
  ProcessDocumentJobData,
  TakeoverTimeoutJobData,
  StaleConversationFollowupJobData,
  StoreCustomerAudioJobData,
  FetchProfilePictureJobData,
  CustomerAudioRetentionJobData,
  StoreChatMediaJobData,
  ChatMediaRetentionJobData,
} from "./types.js";

/**
 * Filas de rotinas agendadas: sem limite o BullMQ guarda TODO job concluído
 * (212 mil chaves / ~290 MB em produção em 04/12/2026). Jobs gerados pelos
 * agendadores (upsertJobScheduler) herdam estas opções. O limite só remove
 * jobs já concluídos/falhos além da contagem; waiting/active/delayed e os
 * agendadores não são tocados.
 */
export const ROUTINE_QUEUE_JOB_OPTIONS = {
  removeOnComplete: { count: 500 },
  removeOnFail: { count: 1000 },
} as const;

/** Nomes das filas de rotina que obrigatoriamente usam ROUTINE_QUEUE_JOB_OPTIONS. */
export const ROUTINE_QUEUE_NAMES = [
  QUEUE_NAMES.TAKEOVER_TIMEOUT,
  QUEUE_NAMES.LEAD_SLA,
  QUEUE_NAMES.UNANSWERED_LEAD_SWEEP,
  QUEUE_NAMES.CUSTOMER_NUDGE,
  QUEUE_NAMES.COMMITMENTS,
  QUEUE_NAMES.PUSH_NOTIFICATIONS,
  QUEUE_NAMES.STALE_CONVERSATION_FOLLOWUP,
  QUEUE_NAMES.CUSTOMER_AUDIO_RETENTION,
  QUEUE_NAMES.CHAT_MEDIA_RETENTION,
] as const;

let processMessageQueue: Queue<ProcessMessageJobData> | null = null;
let sendMessageQueue: Queue<SendMessageJobData> | null = null;
let processDocumentQueue: Queue<ProcessDocumentJobData> | null = null;
let takeoverTimeoutQueue: Queue<TakeoverTimeoutJobData> | null = null;
let staleConversationFollowupQueue: Queue<StaleConversationFollowupJobData> | null = null;

export function getProcessMessageQueue() {
  if (!processMessageQueue) {
    processMessageQueue = new Queue<ProcessMessageJobData>(QUEUE_NAMES.PROCESS_MESSAGE, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 2000 },
        removeOnComplete: { count: 1000 },
        removeOnFail: { count: 5000 },
      },
    });
  }
  return processMessageQueue;
}

export function getSendMessageQueue() {
  if (!sendMessageQueue) {
    sendMessageQueue = new Queue<SendMessageJobData>(QUEUE_NAMES.SEND_MESSAGE, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: { count: 1000 },
        removeOnFail: { count: 5000 },
      },
    });
  }
  return sendMessageQueue;
}

export function getProcessDocumentQueue() {
  if (!processDocumentQueue) {
    processDocumentQueue = new Queue<ProcessDocumentJobData>(QUEUE_NAMES.PROCESS_DOCUMENT, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: { count: 500 },
        removeOnFail: { count: 1000 },
      },
    });
  }
  return processDocumentQueue;
}

export function getTakeoverTimeoutQueue() {
  if (!takeoverTimeoutQueue) {
    takeoverTimeoutQueue = new Queue<TakeoverTimeoutJobData>(QUEUE_NAMES.TAKEOVER_TIMEOUT, {
      connection: getRedisConnection(),
      defaultJobOptions: ROUTINE_QUEUE_JOB_OPTIONS,
    });
  }
  return takeoverTimeoutQueue;
}

let leadSlaQueue: Queue<{}> | undefined;
export function getLeadSlaQueue() {
  if (!leadSlaQueue) leadSlaQueue = new Queue<{}>(QUEUE_NAMES.LEAD_SLA, { connection: getRedisConnection(), defaultJobOptions: ROUTINE_QUEUE_JOB_OPTIONS });
  return leadSlaQueue;
}

let unansweredLeadSweepQueue: Queue<{}> | undefined;
export function getUnansweredLeadSweepQueue() {
  if (!unansweredLeadSweepQueue) unansweredLeadSweepQueue = new Queue<{}>(QUEUE_NAMES.UNANSWERED_LEAD_SWEEP, { connection: getRedisConnection(), defaultJobOptions: ROUTINE_QUEUE_JOB_OPTIONS });
  return unansweredLeadSweepQueue;
}

let customerNudgeQueue: Queue<{}> | undefined;
export function getCustomerNudgeQueue() {
  if (!customerNudgeQueue) customerNudgeQueue = new Queue<{}>(QUEUE_NAMES.CUSTOMER_NUDGE, { connection: getRedisConnection(), defaultJobOptions: ROUTINE_QUEUE_JOB_OPTIONS });
  return customerNudgeQueue;
}

let commitmentsQueue: Queue<{}> | undefined;
export function getCommitmentsQueue() {
  if (!commitmentsQueue) commitmentsQueue = new Queue<{}>(QUEUE_NAMES.COMMITMENTS, { connection: getRedisConnection(), defaultJobOptions: ROUTINE_QUEUE_JOB_OPTIONS });
  return commitmentsQueue;
}

let pushNotificationsQueue: Queue<{}> | undefined;
export function getPushNotificationsQueue() {
  if (!pushNotificationsQueue) pushNotificationsQueue = new Queue<{}>(QUEUE_NAMES.PUSH_NOTIFICATIONS, { connection: getRedisConnection(), defaultJobOptions: ROUTINE_QUEUE_JOB_OPTIONS });
  return pushNotificationsQueue;
}

export function getStaleConversationFollowupQueue() {
  if (!staleConversationFollowupQueue) {
    staleConversationFollowupQueue = new Queue<StaleConversationFollowupJobData>(
      QUEUE_NAMES.STALE_CONVERSATION_FOLLOWUP,
      { connection: getRedisConnection(), defaultJobOptions: ROUTINE_QUEUE_JOB_OPTIONS }
    );
  }
  return staleConversationFollowupQueue;
}

let storeCustomerAudioQueue: Queue<StoreCustomerAudioJobData> | null = null;
export function getStoreCustomerAudioQueue() {
  if (!storeCustomerAudioQueue) {
    storeCustomerAudioQueue = new Queue<StoreCustomerAudioJobData>(QUEUE_NAMES.STORE_CUSTOMER_AUDIO, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 4,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: { count: 500 },
        removeOnFail: { count: 2000 },
      },
    });
  }
  return storeCustomerAudioQueue;
}

let fetchProfilePictureQueue: Queue<FetchProfilePictureJobData> | null = null;
export function getFetchProfilePictureQueue() {
  if (!fetchProfilePictureQueue) {
    fetchProfilePictureQueue = new Queue<FetchProfilePictureJobData>(QUEUE_NAMES.FETCH_PROFILE_PICTURE, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: "exponential", delay: 5000 },
        // Remove ao terminar (ok ou falha final) para liberar o jobId (= contactId) na próxima tentativa.
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
  }
  return fetchProfilePictureQueue;
}

let customerAudioRetentionQueue: Queue<CustomerAudioRetentionJobData> | null = null;
export function getCustomerAudioRetentionQueue() {
  if (!customerAudioRetentionQueue) {
    customerAudioRetentionQueue = new Queue<CustomerAudioRetentionJobData>(QUEUE_NAMES.CUSTOMER_AUDIO_RETENTION, {
      connection: getRedisConnection(),
      defaultJobOptions: ROUTINE_QUEUE_JOB_OPTIONS,
    });
  }
  return customerAudioRetentionQueue;
}

let storeChatMediaQueue: Queue<StoreChatMediaJobData> | null = null;
export function getStoreChatMediaQueue() {
  if (!storeChatMediaQueue) {
    storeChatMediaQueue = new Queue<StoreChatMediaJobData>(QUEUE_NAMES.STORE_CHAT_MEDIA, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 4,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: { count: 500 },
        removeOnFail: { count: 2000 },
      },
    });
  }
  return storeChatMediaQueue;
}

let chatMediaRetentionQueue: Queue<ChatMediaRetentionJobData> | null = null;
export function getChatMediaRetentionQueue() {
  if (!chatMediaRetentionQueue) {
    chatMediaRetentionQueue = new Queue<ChatMediaRetentionJobData>(QUEUE_NAMES.CHAT_MEDIA_RETENTION, {
      connection: getRedisConnection(),
      defaultJobOptions: ROUTINE_QUEUE_JOB_OPTIONS,
    });
  }
  return chatMediaRetentionQueue;
}
