import { AsyncLocalStorage } from "node:async_hooks";

// Consumo de banco POR ROTINA. Cada chamada do cliente administrativo ao Supabase (PostgREST/RPC) é contada e
// atribuída à rotina que a originou (AsyncLocalStorage), sem mexer nas rotinas. Serve para achar, ANTES de uma nova
// indisponibilidade, qual automação gera carga desproporcional: chamadas, tempo no banco, tabelas/RPCs mais usadas.
//
// Saída: (1) um resumo periódico no log (evento "routine_db_rollup", por rotina, ordenado por tempo de banco);
//        (2) alerta no log (evento "routine_db_heavy") quando UMA execução passa dos limites;
//        (3) getRoutineMetricsSnapshot() para quem quiser expor numa rota de saúde.
// Chamadas fora de qualquer rotina ficam em "unattributed" (ex.: resposta da MarIAna, rotas da API).
// Zero mudança de comportamento: só mede; não escreve em banco e não lança erro.
// Leitura dos números: `db_ms` é a latência vista pelo cliente até chegar a resposta, somada entre chamadas concorrentes
// (pode passar do tempo real e sobe para todos quando o banco está lento). `share_db_ms_pct` é, portanto, proporção de
// LATÊNCIA, não de CPU/IO do banco. `errors` inclui 4xx esperados (ex.: 406 de .single() sem linha, 409).
// As chamadas entram na janela ao vivo; o alerta de execução pesada dispara UMA vez, no meio da execução.
// Limitações: chamadas disparadas sem await que terminam depois da rotina caem em "unattributed"; monitores da API que
// não passam por runUnlessDisabled (evolution-monitor, silent-connection-alert, provider-health-monitor) e os jobs
// BullMQ de recebimento/envio também aparecem em "unattributed".

export const UNATTRIBUTED = "unattributed";
const MAX_TARGETS_PER_ROUTINE = 40;

interface TargetStat { calls: number; ms: number }
interface RoutineStat {
  runs: number;
  calls: number;
  dbMs: number;
  errors: number;
  maxRunCalls: number;
  maxRunDbMs: number;
  targets: Map<string, TargetStat>;
}
interface RunCtx { routine: string; calls: number; dbMs: number; errors: number; targets: Map<string, TargetStat>; log: Log; alerted: boolean }

const als = new AsyncLocalStorage<RunCtx>();
let windowStats = new Map<string, RoutineStat>();
let windowStartedAt = Date.now();
const sinceBoot = new Map<string, RoutineStat>();

const newStat = (): RoutineStat => ({ runs: 0, calls: 0, dbMs: 0, errors: 0, maxRunCalls: 0, maxRunDbMs: 0, targets: new Map() });

function statFor(map: Map<string, RoutineStat>, routine: string): RoutineStat {
  let s = map.get(routine);
  if (!s) { s = newStat(); map.set(routine, s); }
  return s;
}

function bump(t: Map<string, TargetStat>, key: string, ms: number) {
  const e = entryFor(t, key);
  e.calls += 1;
  e.ms += ms;
}

function entryFor(t: Map<string, TargetStat>, key: string): TargetStat {
  let e = t.get(key);
  if (!e) {
    if (t.size >= MAX_TARGETS_PER_ROUTINE) key = "(outros)";
    e = t.get(key) ?? { calls: 0, ms: 0 };
    t.set(key, e);
  }
  return e;
}

/** "GET messages", "POST rpc:flag_sla_alerts"… (sem parâmetros de consulta: nada de dado de cliente no log). */
export function classifyRequest(url: string, method = "GET"): string {
  try {
    const p = new URL(url).pathname;
    const m = /\/rest\/v1\/(rpc\/)?([^/?#]+)/.exec(p);
    if (m) return `${method.toUpperCase()} ${m[1] ? "rpc:" : ""}${m[2]}`;
    if (p.includes("/storage/v1/")) return `${method.toUpperCase()} storage`;
    if (p.includes("/auth/v1/")) return `${method.toUpperCase()} auth`;
  } catch { /* url inválida: cai no genérico */ }
  return `${method.toUpperCase()} outro`;
}

/** Registra uma chamada ao banco; atribui à rotina corrente (ou "unattributed"). Nunca lança. */
export function recordDbCall(target: string, ms: number, ok: boolean): void {
  try {
    const ctx = als.getStore();
    const routine = ctx ? ctx.routine : UNATTRIBUTED;
    // Soma JÁ na janela e no acumulado (assim uma rotina longa ou travada aparece no resumo enquanto roda).
    for (const map of [windowStats, sinceBoot]) {
      const s = statFor(map, routine);
      s.calls += 1; s.dbMs += ms; if (!ok) s.errors += 1;
      bump(s.targets, target, ms);
    }
    if (ctx) {
      // totais da execução (para "execução mais pesada" e para o alerta, que dispara UMA vez, no meio da execução)
      ctx.calls += 1; ctx.dbMs += ms; if (!ok) ctx.errors += 1;
      bump(ctx.targets, target, ms);
      if (!ctx.alerted && (ctx.calls >= envInt("ROUTINE_DB_CALLS_WARN", 1500) || ctx.dbMs >= envInt("ROUTINE_DB_MS_WARN", 30_000))) {
        ctx.alerted = true;
        emit(ctx.log, "warn", { event: "routine_db_heavy", routine: ctx.routine, calls: ctx.calls, db_ms: ctx.dbMs, errors: ctx.errors, top: topTargets(ctx.targets, 5) },
          `rotina ${ctx.routine} já fez ${ctx.calls} chamadas ao banco (${ctx.dbMs} ms) numa única execução`);
      }
    }
  } catch { /* métrica nunca derruba chamada */ }
}

/** `fetch` com medição, para o `global.fetch` do cliente Supabase. */
export function instrumentedFetch(base: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const t0 = Date.now();
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    const method = init?.method ?? (typeof input === "object" && "method" in (input as object) ? (input as Request).method : "GET");
    try {
      const res = await base(input, init);
      recordDbCall(classifyRequest(url, method), Date.now() - t0, res.ok);
      return res;
    } catch (err) {
      recordDbCall(classifyRequest(url, method), Date.now() - t0, false);
      throw err;
    }
  }) as typeof fetch;
}

interface Log { warn(...a: unknown[]): void; info?(...a: unknown[]): void; log?(...a: unknown[]): void }

/** No worker o log é o `console`: escreve uma linha só, com o objeto em JSON (fácil de filtrar por "routine_db_rollup"). */
function emit(log: Log, level: "warn" | "info", obj: Record<string, unknown>, msg: string): void {
  if (log === console) { (level === "warn" ? console.warn : console.log)(msg, JSON.stringify(obj)); return; }
  (level === "info" ? (log.info ?? log.log ?? log.warn) : log.warn).call(log, obj, msg);
}

const envInt = (name: string, def: number) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : def; };

/** Executa `fn` atribuindo todas as chamadas ao banco à rotina `routine`. Alerta se UMA execução for pesada. */
export async function runWithRoutine<T>(routine: string, fn: () => Promise<T>, log: Log = console): Promise<T> {
  const ctx: RunCtx = { routine, calls: 0, dbMs: 0, errors: 0, targets: new Map(), log, alerted: false };
  try {
    return await als.run(ctx, fn);
  } finally {
    try {
      // as chamadas já foram somadas ao vivo; aqui só entram a contagem de execuções e os máximos por execução
      for (const map of [windowStats, sinceBoot]) {
        const s = statFor(map, routine);
        s.runs += 1;
        s.maxRunCalls = Math.max(s.maxRunCalls, ctx.calls);
        s.maxRunDbMs = Math.max(s.maxRunDbMs, ctx.dbMs);
      }
    } catch { /* métrica nunca derruba rotina */ }
  }
}

function topTargets(t: Map<string, TargetStat>, n: number) {
  return [...t.entries()].sort((a, b) => b[1].ms - a[1].ms || b[1].calls - a[1].calls).slice(0, n).map(([target, v]) => ({ target, calls: v.calls, ms: v.ms }));
}

export interface RoutineSnapshot {
  routine: string; runs: number; calls: number; db_ms: number; errors: number;
  avg_calls_per_run: number; max_calls_in_run: number; max_db_ms_in_run: number; share_db_ms_pct: number;
  top: { target: string; calls: number; ms: number }[];
}

function toSnapshot(map: Map<string, RoutineStat>): RoutineSnapshot[] {
  const total = [...map.values()].reduce((a, s) => a + s.dbMs, 0) || 1;
  return [...map.entries()].map(([routine, s]) => ({
    routine, runs: s.runs, calls: s.calls, db_ms: s.dbMs, errors: s.errors,
    avg_calls_per_run: s.runs ? Math.round(s.calls / s.runs) : s.calls,
    max_calls_in_run: s.maxRunCalls, max_db_ms_in_run: s.maxRunDbMs,
    share_db_ms_pct: Math.round((s.dbMs / total) * 1000) / 10,
    top: topTargets(s.targets, 5),
  })).sort((a, b) => b.db_ms - a.db_ms);
}

/** Acumulado desde a partida do processo. */
export function getRoutineMetricsSnapshot(): RoutineSnapshot[] { return toSnapshot(sinceBoot); }

/** Fecha a janela atual: devolve o resumo dela e começa outra. */
export function drainRoutineMetricsWindow(): { windowMinutes: number; routines: RoutineSnapshot[] } {
  const snap = toSnapshot(windowStats);
  const windowMinutes = Math.max(1, Math.round((Date.now() - windowStartedAt) / 60_000));
  windowStats = new Map();
  windowStartedAt = Date.now();
  return { windowMinutes, routines: snap };
}

/** Só para testes. */
export function resetRoutineMetrics(): void { windowStats = new Map(); sinceBoot.clear(); windowStartedAt = Date.now(); }

/** Resumo periódico no log (padrão: 15 min), uma linha por rotina com atividade. Não escreve em banco. */
export function startRoutineMetricsReporter(service: string, log: Log = console, everyMs = envInt("ROUTINE_METRICS_EVERY_MS", 15 * 60_000)): NodeJS.Timeout {
  const timer = setInterval(() => {
    try {
      const { windowMinutes, routines } = drainRoutineMetricsWindow();
      for (const r of routines) {
        if (r.calls === 0) continue;
        emit(log, "info", { event: "routine_db_rollup", service, window_min: windowMinutes, ...r }, `banco por rotina (${service}): ${r.routine} ${r.calls} chamadas, ${r.db_ms} ms, ${r.share_db_ms_pct}% do tempo de banco`);
      }
    } catch { /* idem */ }
  }, everyMs);
  timer.unref();
  return timer;
}
