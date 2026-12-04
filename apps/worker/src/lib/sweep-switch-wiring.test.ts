import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SWEEP_NAMES } from "@aula-agente/shared";

// Garante que toda rotina listada em SWEEP_NAMES realmente consulta a chave DISABLED_SWEEPS.
// (Sem isso, alguém poderia adicionar o nome à lista e esquecer de ligar a chave à rotina.)
const WHERE: Record<string, string> = {
  "stale-conversation-followup": "../workers/stale-conversation-followup.ts",
  "lead-sla": "../workers/lead-sla.ts",
  "unanswered-lead-sweep": "../workers/unanswered-lead-sweep.ts",
  "customer-nudge": "../workers/customer-nudge.ts",
  "commitments": "../workers/commitments.ts",
  "takeover-timeout": "../workers/takeover-timeout.ts",
  "push-notifications": "../workers/push-notifications.ts",
  "exception-alerts": "../workers/exception-alerts.ts",
  "chat-media-retention": "../workers/store-chat-media.ts",
  "customer-audio-retention": "../workers/store-customer-audio.ts",
  "health-monitor": "../../../api/src/services/health-monitor.ts",
  "auto-recover": "../../../api/src/services/auto-recover.ts",
};

describe("chave DISABLED_SWEEPS está ligada a cada rotina", () => {
  it("todas as rotinas conhecidas têm local mapeado", () => {
    expect(Object.keys(WHERE).sort()).toEqual([...SWEEP_NAMES].sort());
  });
  for (const name of SWEEP_NAMES) {
    it(`${name} chama runUnlessDisabled("${name}")`, () => {
      const src = readFileSync(fileURLToPath(new URL(WHERE[name], import.meta.url)), "utf8");
      expect(src).toContain(`runUnlessDisabled("${name}"`);
    });
  }
});
