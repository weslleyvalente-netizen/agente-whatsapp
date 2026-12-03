import type { ColetaCredito } from "@aula-agente/shared";

export interface ColetaSnapshot {
  coletadoEm: string;
  lastSuccessAt: string | null;
  rows: ColetaCredito[];
}

const DEFAULT_BASE_URL = "https://ferramentas.motoetrilha.com.br";
const STATUS_TIMEOUT_MS = 4_000;
const COLETA_TIMEOUT_MS = 8_000;
const REVALIDATE_MS = 15 * 60_000;

let cache: (ColetaSnapshot & { fetchedAt: number }) | null = null;

/** Só para testes. */
export function __resetColetaCacheForTests(): void {
  cache = null;
}

function baseUrl(): string {
  return (process.env.CONSORCIO_COLETA_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

async function getJson(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function publicSnapshot(c: ColetaSnapshot): ColetaSnapshot {
  return { coletadoEm: c.coletadoEm, lastSuccessAt: c.lastSuccessAt, rows: c.rows };
}

/** Nunca lança: com erro devolve o último cache ou null. */
export async function getColetaSnapshot(opts: { fetchImpl?: typeof fetch; now?: () => number } = {}): Promise<ColetaSnapshot | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = (opts.now ?? Date.now)();
  const base = baseUrl();
  try {
    const status = (await getJson(fetchImpl, `${base}/status`, STATUS_TIMEOUT_MS)) as {
      coletado_em?: string;
      last_success_at?: string | null;
    };
    const statusColetadoEm = typeof status?.coletado_em === "string" ? status.coletado_em : null;
    const lastSuccessAt = (typeof status?.last_success_at === "string" && status.last_success_at) || statusColetadoEm;

    const fresh = cache !== null && now - cache.fetchedAt <= REVALIDATE_MS;
    if (cache && fresh && statusColetadoEm === cache.coletadoEm) {
      cache.lastSuccessAt = lastSuccessAt;
      return publicSnapshot(cache);
    }

    const body = (await getJson(fetchImpl, `${base}/ferramentas/coleta.json`, COLETA_TIMEOUT_MS)) as {
      coletado_em?: string;
      creditos?: (ColetaCredito & { historico_lance_livre?: unknown })[];
    };
    if (!body || typeof body.coletado_em !== "string" || !Array.isArray(body.creditos)) throw new Error("coleta.json inválido");
    const rows = body.creditos.map(({ historico_lance_livre: _drop, ...r }) => r as ColetaCredito);
    cache = { coletadoEm: body.coletado_em, lastSuccessAt: lastSuccessAt ?? body.coletado_em, rows, fetchedAt: now };
    return publicSnapshot(cache);
  } catch (err) {
    console.error("[coleta-client] falha ao ler o site de grupos:", err instanceof Error ? err.message : "erro");
    return cache ? publicSnapshot(cache) : null;
  }
}
