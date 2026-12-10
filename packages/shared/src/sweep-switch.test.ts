import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  SWEEP_NAMES,
  EXPLICIT_ONLY_SWEEPS,
  parseDisabledSweeps,
  isSweepDisabled,
  announceSweepSwitch,
  runUnlessDisabled,
  resetSweepSwitchLogThrottle,
  setSweepRunWrapper,
} from "./sweep-switch.js";

const quietLog = () => ({ log: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe("parseDisabledSweeps", () => {
  it("variável ausente ou vazia não desliga nada", () => {
    expect(parseDisabledSweeps(undefined)).toEqual({ disabled: [], unknown: [] });
    expect(parseDisabledSweeps("")).toEqual({ disabled: [], unknown: [] });
    expect(parseDisabledSweeps("  , ; ")).toEqual({ disabled: [], unknown: [] });
  });

  it("aceita lista separada por vírgula, espaço ou ponto e vírgula, sem diferenciar maiúsculas", () => {
    const r = parseDisabledSweeps(" Stale-Conversation-Followup, lead-sla;customer-nudge ");
    expect(r.disabled.sort()).toEqual(["customer-nudge", "lead-sla", "stale-conversation-followup"]);
    expect(r.unknown).toEqual([]);
  });

  it("'all' e 'todas' desligam as varreduras, mas NÃO as redes de segurança (takeover, health-monitor, auto-recover)", () => {
    const expected = SWEEP_NAMES.filter((n) => !EXPLICIT_ONLY_SWEEPS.includes(n));
    expect(parseDisabledSweeps("all").disabled).toEqual(expected);
    expect(parseDisabledSweeps("todas").disabled).toEqual(expected);
    for (const n of EXPLICIT_ONLY_SWEEPS) expect(parseDisabledSweeps("all").disabled).not.toContain(n);
  });

  it("as redes de segurança só desligam por nome explícito (inclusive junto de 'all')", () => {
    const r = parseDisabledSweeps("all,auto-recover");
    expect(r.disabled).toContain("auto-recover");
    expect(r.disabled).not.toContain("health-monitor");
    expect(parseDisabledSweeps("takeover-timeout").disabled).toEqual(["takeover-timeout"]);
  });

  it("aceita aspas nas pontas e underscore no lugar de hífen", () => {
    expect(parseDisabledSweeps('"lead-sla"').disabled).toEqual(["lead-sla"]);
    expect(parseDisabledSweeps("'customer-nudge','lead_sla'").disabled.sort()).toEqual(["customer-nudge", "lead-sla"]);
    expect(parseDisabledSweeps("Stale_Conversation_Followup").disabled).toEqual(["stale-conversation-followup"]);
  });

  it("'all' junto de nome inválido: desliga as varreduras e acusa o inválido", () => {
    const r = parseDisabledSweeps("all,typo-x");
    expect(r.unknown).toEqual(["typo-x"]);
    expect(r.disabled).toContain("lead-sla");
  });

  it("nome errado vai para unknown e NÃO desliga nada (mas as válidas continuam desligadas)", () => {
    const r = parseDisabledSweeps("stale-conversation-follow-up,lead-sla");
    expect(r.disabled).toEqual(["lead-sla"]);
    expect(r.unknown).toEqual(["stale-conversation-follow-up"]);
  });

  it("duplicatas não repetem", () => {
    expect(parseDisabledSweeps("lead-sla,lead-sla").disabled).toEqual(["lead-sla"]);
  });

  it("nunca inclui rotinas de recebimento, resposta ou envio", () => {
    for (const bad of ["process-message", "send-message", "webhook", "process-document"]) {
      expect((SWEEP_NAMES as readonly string[]).includes(bad)).toBe(false);
    }
  });
});

describe("isSweepDisabled", () => {
  it("lê do ambiente informado", () => {
    expect(isSweepDisabled("customer-nudge", { DISABLED_SWEEPS: "customer-nudge" })).toBe(true);
    expect(isSweepDisabled("lead-sla", { DISABLED_SWEEPS: "customer-nudge" })).toBe(false);
    expect(isSweepDisabled("lead-sla", {})).toBe(false);
  });
});

describe("announceSweepSwitch", () => {
  it("avisa as desligadas (warn) e os nomes desconhecidos (error)", () => {
    const log = quietLog();
    const st = announceSweepSwitch("worker", log, { DISABLED_SWEEPS: "lead-sla,typo-x" });
    expect(st.disabled).toEqual(["lead-sla"]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.error.mock.calls[0])).toContain("typo-x");
  });

  it("sem variável não escreve nada", () => {
    const log = quietLog();
    announceSweepSwitch("worker", log, {});
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });
});

describe("runUnlessDisabled", () => {
  beforeEach(() => resetSweepSwitchLogThrottle());

  it("roda a função quando a rotina está ligada", async () => {
    const fn = vi.fn().mockResolvedValue(42);
    const r = await runUnlessDisabled("lead-sla", fn, { env: {}, log: quietLog() });
    expect(r).toEqual({ ran: true, value: 42 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("NÃO chama a função quando desligada (nenhum acesso a banco/Redis)", async () => {
    const fn = vi.fn();
    const r = await runUnlessDisabled("lead-sla", fn, { env: { DISABLED_SWEEPS: "lead-sla" }, log: quietLog() });
    expect(r).toEqual({ ran: false });
    expect(fn).not.toHaveBeenCalled();
  });

  it("limita o aviso de 'pulada' a 1 a cada 30 min por rotina", async () => {
    const log = quietLog();
    let t = 1_000_000;
    const env = { DISABLED_SWEEPS: "lead-sla" };
    await runUnlessDisabled("lead-sla", vi.fn(), { env, log, now: () => t });
    await runUnlessDisabled("lead-sla", vi.fn(), { env, log, now: () => (t += 60_000) });
    expect(log.warn).toHaveBeenCalledTimes(1);
    await runUnlessDisabled("lead-sla", vi.fn(), { env, log, now: () => (t += 31 * 60_000) });
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it("propaga o erro da função quando ligada", async () => {
    await expect(runUnlessDisabled("lead-sla", async () => { throw new Error("boom"); }, { env: {}, log: quietLog() })).rejects.toThrow("boom");
  });
});

describe("setSweepRunWrapper (medição por rotina)", () => {
  it("envolve só rotinas ligadas e repassa o nome", async () => {
    const seen: string[] = [];
    setSweepRunWrapper(async (name, fn) => { seen.push(name); return fn(); });
    try {
      await runUnlessDisabled("lead-sla", async () => 1, { env: {}, log: quietLog() });
      await runUnlessDisabled("customer-nudge", async () => 1, { env: { DISABLED_SWEEPS: "customer-nudge" }, log: quietLog() });
      expect(seen).toEqual(["lead-sla"]);
    } finally { setSweepRunWrapper(null); }
  });
});
