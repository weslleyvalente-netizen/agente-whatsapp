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

describe("filas de rotina têm limite de jobs concluídos/falhos", () => {
  it("cobre exatamente as 9 filas de rotina", () => {
    expect(ROUTINE_GETTERS).toHaveLength(ROUTINE_QUEUE_NAMES.length);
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
