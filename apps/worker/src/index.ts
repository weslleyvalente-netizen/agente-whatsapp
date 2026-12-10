import "dotenv/config";
import { announceSweepSwitch, setSweepRunWrapper } from "@aula-agente/shared";
import { runWithRoutine, startRoutineMetricsReporter } from "@aula-agente/database";
import { startProcessMessageWorker } from "./workers/process-message.js";
import { startSendMessageWorker } from "./workers/send-message.js";
import { startProcessDocumentWorker } from "./workers/process-document.js";
import { startTakeoverTimeoutWorker } from "./workers/takeover-timeout.js";
import { startStaleConversationFollowupWorker } from "./workers/stale-conversation-followup.js";
import { startLeadSlaWorker } from "./workers/lead-sla.js";
import { startExceptionAlertsWorker } from "./workers/exception-alerts.js";
import { startUnansweredLeadSweepWorker } from "./workers/unanswered-lead-sweep.js";
import { startCustomerNudgeWorker } from "./workers/customer-nudge.js";
import { startCommitmentsWorker } from "./workers/commitments.js";
import { startPushNotificationsWorker } from "./workers/push-notifications.js";
import { startStoreChatMediaWorker, startChatMediaRetentionWorker } from "./workers/store-chat-media.js";
import { startStoreCustomerAudioWorker, startCustomerAudioRetentionWorker } from "./workers/store-customer-audio.js";
import { startFetchProfilePictureWorker } from "./workers/fetch-profile-picture.js";

import {startConversationFinancingWorker} from './workers/conversation-financing.js';
import { startFinancingWorker } from './workers/financing.js';

async function main() {
  console.log("Starting workers...");
  announceSweepSwitch("worker");
  // Consumo de banco por rotina (só mede; resumo no log a cada 15 min)
  setSweepRunWrapper((name, fn) => runWithRoutine(name, fn));
  startRoutineMetricsReporter("worker");

  const workers: Array<{ close(): Promise<unknown> }> = [
    startProcessMessageWorker(),
    startSendMessageWorker(),
    startProcessDocumentWorker(),
    startTakeoverTimeoutWorker(),
    startStaleConversationFollowupWorker(),
    startLeadSlaWorker(),
    startPushNotificationsWorker(),
    startUnansweredLeadSweepWorker(),
    startCustomerNudgeWorker(),
    startCommitmentsWorker(),
    startStoreCustomerAudioWorker(),
    startCustomerAudioRetentionWorker(),
    startStoreChatMediaWorker(),
    startChatMediaRetentionWorker(),
    startFetchProfilePictureWorker(),
  ];

  if (process.env.FINANCING_AI_ENABLED === 'true') workers.push(await startConversationFinancingWorker());
  if (process.env.FINANCING_MODE === 'mock') workers.push(await startFinancingWorker());

  // P0a: alertas de exceção de SLA. Inerte sem settings.exception_alerts_mode (shadow/on); EXCEPTION_ALERTS_DISABLED=1 nem cria o timer.
  const exceptionAlertsTimer = startExceptionAlertsWorker();

  console.log(`${workers.length} workers started successfully`);

  // Graceful shutdown
  const shutdown = async () => {
    console.log("Shutting down workers...");
    if (exceptionAlertsTimer) clearInterval(exceptionAlertsTimer);
    await Promise.all(workers.map((w) => w.close()));
    process.exit(0);
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error("Worker startup failed:", err);
  process.exit(1);
});
