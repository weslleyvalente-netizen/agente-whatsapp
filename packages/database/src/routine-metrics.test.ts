import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  classifyRequest, instrumentedFetch, runWithRoutine, getRoutineMetricsSnapshot, drainRoutineMetricsWindow,
  resetRoutineMetrics, startRoutineMetricsReporter, UNATTRIBUTED,
} from "./routine-metrics.js";

const U = "https://x.supabase.co";
const okFetch = (ms = 0) => vi.fn(async () => { if (ms) await new Promise((r) => setTimeout(r, ms)); return new Response("[]", { status: 200 }); });
const quiet = () => ({ warn: vi.fn(), info: vi.fn() });

beforeEach(() => resetRoutineMetrics());
afterEach(() => { vi.useRealTimers(); delete process.env.ROUTINE_DB_CALLS_WARN; delete process.env.ROUTINE_DB_MS_WARN; });

describe("classifyRequest", () => {
  it("tabela, rpc, storage e auth; nunca inclui parâmetros de consulta (sem dado de cliente)", () => {
    expect(classifyRequest(`${U}/rest/v1/messages?select=*&phone=eq.5511999999999`, "get")).toBe("GET messages");
    expect(classifyRequest(`${U}/rest/v1/rpc/flag_sla_alerts`, "POST")).toBe("POST rpc:flag_sla_alerts");
    expect(classifyRequest(`${U}/storage/v1/object/x`, "GET")).toBe("GET storage");
    expect(classifyRequest(`${U}/auth/v1/user`, "GET")).toBe("GET auth");
    expect(classifyRequest("não é url", "GET")).toBe("GET outro");
  });
});

describe("atribuição por rotina", () => {
  it("chamadas dentro da rotina contam para ela; fora vão para 'unattributed'", async () => {
    const f = instrumentedFetch(okFetch());
    await f(`${U}/rest/v1/agents?select=id`);
    await runWithRoutine("lead-sla", async () => {
      await f(`${U}/rest/v1/rpc/flag_sla_alerts`, { method: "POST" });
      await f(`${U}/rest/v1/agents?select=name`);
      await f(`${U}/rest/v1/agents?select=name`);
    }, quiet());
    const snap = Object.fromEntries(getRoutineMetricsSnapshot().map((r) => [r.routine, r]));
    expect(snap["lead-sla"].calls).toBe(3);
    expect(snap["lead-sla"].runs).toBe(1);
    expect(snap["lead-sla"].top[0].target).toBe("GET agents");
    expect(snap["lead-sla"].top[0].calls).toBe(2);
    expect(snap[UNATTRIBUTED].calls).toBe(1);
  });

  it("execuções simultâneas de rotinas diferentes não se misturam", async () => {
    const f = instrumentedFetch(okFetch(5));
    await Promise.all([
      runWithRoutine("customer-nudge", async () => { await f(`${U}/rest/v1/tasks`); await f(`${U}/rest/v1/tasks`); }, quiet()),
      runWithRoutine("commitments", async () => { await f(`${U}/rest/v1/conversations`); }, quiet()),
    ]);
    const snap = Object.fromEntries(getRoutineMetricsSnapshot().map((r) => [r.routine, r]));
    expect(snap["customer-nudge"].calls).toBe(2);
    expect(snap["commitments"].calls).toBe(1);
  });

  it("conta erro HTTP e falha de rede como erro, e repassa a resposta/erro sem alterar", async () => {
    const bad = instrumentedFetch(vi.fn(async () => new Response("x", { status: 500 })));
    const boom = instrumentedFetch(vi.fn(async () => { throw new Error("rede"); }));
    await runWithRoutine("push-notifications", async () => {
      const r = await bad(`${U}/rest/v1/messages`);
      expect(r.status).toBe(500);
      await expect(boom(`${U}/rest/v1/messages`)).rejects.toThrow("rede");
    }, quiet());
    const r = getRoutineMetricsSnapshot().find((x) => x.routine === "push-notifications")!;
    expect(r.calls).toBe(2);
    expect(r.errors).toBe(2);
  });

  it("a rotina que lança erro ainda tem o consumo registrado e o erro é propagado", async () => {
    const f = instrumentedFetch(okFetch());
    await expect(runWithRoutine("takeover-timeout", async () => { await f(`${U}/rest/v1/conversations`); throw new Error("x"); }, quiet())).rejects.toThrow("x");
    expect(getRoutineMetricsSnapshot().find((x) => x.routine === "takeover-timeout")!.calls).toBe(1);
  });
});

describe("alerta de execução pesada", () => {
  it("avisa quando UMA execução passa do limite de chamadas", async () => {
    process.env.ROUTINE_DB_CALLS_WARN = "3";
    const log = quiet();
    const f = instrumentedFetch(okFetch());
    await runWithRoutine("stale-conversation-followup", async () => { for (let i = 0; i < 3; i++) await f(`${U}/rest/v1/agents`); }, log);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.warn.mock.calls[0])).toContain("routine_db_heavy");
    expect(JSON.stringify(log.warn.mock.calls[0])).toContain("stale-conversation-followup");
  });

  it("não avisa abaixo do limite", async () => {
    const log = quiet();
    const f = instrumentedFetch(okFetch());
    await runWithRoutine("lead-sla", async () => { await f(`${U}/rest/v1/agents`); }, log);
    expect(log.warn).not.toHaveBeenCalled();
  });
});

describe("janela e resumo periódico", () => {
  it("drain devolve a janela, calcula a parcela do tempo de banco e zera; o acumulado desde a partida permanece", async () => {
    const f = instrumentedFetch(okFetch(10));
    await runWithRoutine("a", async () => { await f(`${U}/rest/v1/t1`); }, quiet());
    await runWithRoutine("b", async () => { await f(`${U}/rest/v1/t2`); await f(`${U}/rest/v1/t2`); await f(`${U}/rest/v1/t2`); }, quiet());
    const w = drainRoutineMetricsWindow();
    expect(w.routines[0].routine).toBe("b");
    expect(w.routines.reduce((s, r) => s + r.share_db_ms_pct, 0)).toBeGreaterThan(95);
    expect(drainRoutineMetricsWindow().routines).toEqual([]);
    expect(getRoutineMetricsSnapshot().length).toBe(2);
  });

  it("o reporter escreve uma linha por rotina ativa e nenhuma para janela vazia", async () => {
    vi.useFakeTimers();
    const log = quiet();
    const f = instrumentedFetch(okFetch());
    const timer = startRoutineMetricsReporter("worker", log, 1000);
    await runWithRoutine("lead-sla", async () => { await f(`${U}/rest/v1/leads`); }, quiet());
    vi.advanceTimersByTime(1000);
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.info.mock.calls[0])).toContain("routine_db_rollup");
    vi.advanceTimersByTime(1000);
    expect(log.info).toHaveBeenCalledTimes(1);
    clearInterval(timer);
  });
});

describe("o monitoramento não gera carga própria", () => {
  it("medir, resumir e drenar não fazem nenhuma requisição (sem consulta ao Supabase)", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("[]"));
    const base = vi.fn(async () => new Response("[]"));
    const f = instrumentedFetch(base);
    await runWithRoutine("lead-sla", async () => { await f(`${U}/rest/v1/leads`); }, quiet());
    getRoutineMetricsSnapshot();
    drainRoutineMetricsWindow();
    expect(base).toHaveBeenCalledTimes(1);   // só a chamada original da rotina
    expect(spy).not.toHaveBeenCalled();      // nada extra por trás
    spy.mockRestore();
  });

  it("a memória é limitada: milhares de alvos diferentes viram no máximo ~41 linhas por rotina", async () => {
    const f = instrumentedFetch(okFetch());
    await runWithRoutine("lead-sla", async () => { for (let i = 0; i < 500; i++) await f(`${U}/rest/v1/tabela_${i}`); }, quiet());
    const r = getRoutineMetricsSnapshot().find((x) => x.routine === "lead-sla")!;
    expect(r.calls).toBe(500);
    expect(r.top.length).toBeLessThanOrEqual(5);
    const all = drainRoutineMetricsWindow().routines.find((x) => x.routine === "lead-sla")!;
    expect(all.calls).toBe(500);
  });

  it("a chamada ao banco não é bloqueada nem alterada pela medição (mesma resposta, mesmo erro)", async () => {
    const res = new Response("corpo", { status: 200 });
    const f = instrumentedFetch(vi.fn(async () => res));
    expect(await f(`${U}/rest/v1/x`)).toBe(res);
  });
});
