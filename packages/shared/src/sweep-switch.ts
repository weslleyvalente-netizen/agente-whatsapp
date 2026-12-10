// Chave para desligar rotinas periódicas ("varreduras") pelo AMBIENTE, sem depender do Redis nem de banco.
//
// Motivo: a pausa de uma fila no BullMQ mora no Redis. Se o Redis for recriado, reiniciado sem persistência ou
// limpo, a pausa some e a rotina volta sozinha. Variável de ambiente configurada no serviço (EasyPanel) sobrevive
// a reinícios e a novos deploys e só muda quando alguém a altera de propósito.
//
// Uso: DISABLED_SWEEPS="stale-conversation-followup,customer-nudge"  (nomes separados por vírgula)
//      DISABLED_SWEEPS="all"                                           (todas as rotinas listadas em SWEEP_NAMES)
// Sem a variável (ou vazia): nada é desligado (comportamento atual).
// Desliga SÓ as rotinas periódicas listadas. Nunca afeta recebimento (webhook), resposta da MarIAna nem envio.
//
// ATENÇÃO — "all" NÃO inclui as redes de segurança (EXPLICIT_ONLY_SWEEPS): elas só desligam se o nome for escrito:
//   takeover-timeout  desligado: conversa assumida por humano nunca volta sozinha para a MarIAna.
//   health-monitor    desligado: param os avisos de silêncio/Redis/Evolution e o banner de saúde fica congelado.
//   auto-recover      desligado: para a recuperação automática de mensagens.
// Os monitores da API evolution-monitor, silent-connection-alert e provider-health-monitor NÃO usam esta chave:
// cada um tem a sua (EVOLUTION_MONITOR_DISABLED=1, SILENT_CONNECTION_ALERT_DISABLED=1, PROVIDER_HEALTH_MONITOR_DISABLED=1).
// O valor aceita aspas nas pontas e "_" no lugar de "-" (ex.: "lead_sla").

export const SWEEP_NAMES = [
  // worker
  "stale-conversation-followup",
  "lead-sla",
  "unanswered-lead-sweep",
  "customer-nudge",
  "commitments",
  "takeover-timeout",
  "push-notifications",
  "exception-alerts",
  "chat-media-retention",
  "customer-audio-retention",
  // api
  "health-monitor",
  "auto-recover",
] as const;

export type SweepName = (typeof SWEEP_NAMES)[number];

/** Só desligam quando o nome é escrito; "all"/"todas" não as incluem (são redes de segurança). */
export const EXPLICIT_ONLY_SWEEPS: readonly SweepName[] = ["takeover-timeout", "health-monitor", "auto-recover"];

export const SWEEP_SWITCH_ENV = "DISABLED_SWEEPS";

export interface SweepSwitchState {
  /** Rotinas desligadas (nomes válidos). */
  disabled: SweepName[];
  /** Nomes escritos na variável que não existem (provável erro de digitação: a rotina NÃO foi desligada). */
  unknown: string[];
}

type Env = Record<string, string | undefined>;

export function parseDisabledSweeps(raw: string | undefined): SweepSwitchState {
  const tokens = (raw ?? "")
    .split(/[,\s;]+/)
    .map((t) => t.trim().replace(/^["'`]+|["'`]+$/g, "").toLowerCase().replace(/_/g, "-"))
    .filter(Boolean);
  const valid = new Set<string>(SWEEP_NAMES);
  const disabled = new Set<SweepName>();
  const unknown: string[] = [];
  for (const t of tokens) {
    if (t === "all" || t === "todas") { for (const n of SWEEP_NAMES) if (!EXPLICIT_ONLY_SWEEPS.includes(n)) disabled.add(n); }
    else if (valid.has(t)) disabled.add(t as SweepName);
    else unknown.push(t);
  }
  return { disabled: [...disabled], unknown };
}

export function getSweepSwitchState(env: Env = process.env): SweepSwitchState {
  return parseDisabledSweeps(env[SWEEP_SWITCH_ENV]);
}

export function isSweepDisabled(name: SweepName, env: Env = process.env): boolean {
  return getSweepSwitchState(env).disabled.includes(name);
}

interface SwitchLog {
  log?(...a: unknown[]): void;
  warn(...a: unknown[]): void;
  error(...a: unknown[]): void;
}

/** Chamar uma vez na partida do processo: deixa claro no log quais rotinas estão desligadas e acusa nomes inválidos. */
export function announceSweepSwitch(service: string, log: SwitchLog = console, env: Env = process.env): SweepSwitchState {
  const state = getSweepSwitchState(env);
  if (state.disabled.length > 0) {
    log.warn({ event: "sweeps_disabled_by_env", service, sweeps: state.disabled }, `${service}: rotinas desligadas por ${SWEEP_SWITCH_ENV}: ${state.disabled.join(", ")}`);
  }
  if (state.unknown.length > 0) {
    log.error({ event: "sweeps_env_unknown_name", service, unknown: state.unknown, valid: SWEEP_NAMES }, `${service}: ${SWEEP_SWITCH_ENV} tem nome(s) desconhecido(s) (${state.unknown.join(", ")}): essas rotinas NÃO foram desligadas`);
  }
  return state;
}

const SKIP_LOG_EVERY_MS = 30 * 60_000;
const lastSkipLog = new Map<SweepName, number>();

/** Só para testes. */
export function resetSweepSwitchLogThrottle(): void {
  lastSkipLog.clear();
}

/**
 * Executa `fn` somente se a rotina não estiver desligada. Quando desligada, não toca banco nem Redis e devolve `{ ran: false }`.
 * O aviso de "pulada" é limitado a 1 a cada 30 min por rotina, para não poluir o log.
 */
type RunWrapper = <T>(name: SweepName, fn: () => Promise<T>) => Promise<T>;
let runWrapper: RunWrapper | null = null;
/** Registrado na partida do processo (ex.: medição de banco por rotina). Só envolve rotinas LIGADAS. */
export function setSweepRunWrapper(w: RunWrapper | null): void { runWrapper = w; }

export async function runUnlessDisabled<T>(
  name: SweepName,
  fn: () => Promise<T>,
  opts: { env?: Env; log?: SwitchLog; now?: () => number } = {}
): Promise<{ ran: true; value: T } | { ran: false }> {
  const env = opts.env ?? process.env;
  if (!isSweepDisabled(name, env)) return { ran: true, value: await (runWrapper ? runWrapper(name, fn) : fn()) };
  const now = (opts.now ?? Date.now)();
  const last = lastSkipLog.get(name);
  if (last === undefined || now - last >= SKIP_LOG_EVERY_MS) {
    lastSkipLog.set(name, now);
    (opts.log ?? console).warn({ event: "sweep_disabled_by_env", sweep: name }, `rotina ${name} desligada por ${SWEEP_SWITCH_ENV}; ciclo ignorado`);
  }
  return { ran: false };
}
