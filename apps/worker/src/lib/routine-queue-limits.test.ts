import { describe, it, expect, vi } from "vitest";

// Captura (nome, opções) de cada Queue criada, sem tocar o Redis.
const created = vi.hoisted(() => [] as Array<{ name: string; opts: any }>);
vi.mock("bullmq", () => ({
  Queue: class {
    constructor(name: string, opts: any) {
      created.push({ name, opts });
    }
  },
}));
vi.mock("ioredis", () => ({ Redis: class {} }));

import * as queues from "@aula-agente/queue";
import { QUEUE_NAMES } from "@aula-agente/shared";

const { ROUTINE_QUEUE_NAMES, ROUTINE_QUEUE_JOB_OPTIONS } = queues;

const ROUTINE_GETTERS = [
  queues.getTakeoverTimeoutQueue,
  queues.getLeadSlaQueue,
  queues.getUnansweredLeadSweepQueue,
  queues.getCustomerNudgeQueue,
  queues.getCommitmentsQueue,
  queues.getPushNotificationsQueue,
  queues.getStaleConversationFollowupQueue,
  queues.getCustomerAudioRetentionQueue,
  queues.getChatMediaRetentionQueue,
];

// Filas que NÃO são de rotina (têm limite próprio e opções específicas).
const NON_ROUTINE_QUEUES = [
  "process-message",
  "send-message",
  "process-document",
  "store-customer-audio",
  "store-chat-media",
  "fetch-profile-picture",
];

describe("filas de rotina têm limite de jobs concluídos/falhos", () => {
  it("cobre exatamente as 9 filas de rotina", () => {
    expect(ROUTINE_GETTERS).toHaveLength(ROUTINE_QUEUE_NAMES.length);
  });

  it("toda fila declarada em QUEUE_NAMES é de rotina (com limite) ou está na lista explícita de não-rotina", () => {
    // Uma fila nova em QUEUE_NAMES obriga a classificá-la aqui: evita fila de rotina sem limite.
    const all = Object.values(QUEUE_NAMES) as string[];
    const classified = [...ROUTINE_QUEUE_NAMES, ...NON_ROUTINE_QUEUES] as string[];
    expect([...all].sort()).toEqual([...classified].sort());
  });

  it("toda fila de rotina é criada com removeOnComplete/removeOnFail por contagem", () => {
    for (const getter of ROUTINE_GETTERS) getter();
    const byName = new Map(created.map((c) => [c.name, c.opts]));
    for (const name of ROUTINE_QUEUE_NAMES) {
      const opts = byName.get(name);
      expect(opts, `fila ${name} não foi criada`).toBeDefined();
      expect(opts.defaultJobOptions, `fila ${name} sem defaultJobOptions`).toEqual(ROUTINE_QUEUE_JOB_OPTIONS);
      expect(opts.defaultJobOptions.removeOnComplete).toEqual({ count: 500 });
      expect(opts.defaultJobOptions.removeOnFail).toEqual({ count: 1000 });
    }
  });
});
