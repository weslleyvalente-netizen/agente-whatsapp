import type { ColetaCredito } from "@aula-agente/shared";

export interface ColetaSnapshot {
  coletadoEm: string;
  lastSuccessAt: string | null;
  rows: ColetaCredito[];
}

const DEFAULT_BASE_URL = "https://ferramentas.motoetrilha.com.br";
const STATUS_TIMEOUT_MS = 4_000;
// Prazo total para status + coleta.json juntos.
const TOTAL_TIMEOUT_MS = 8_000;
const REVALIDATE_MS = 15 * 60_000;

let cache: (ColetaSnapshot & { fetchedAt: number }) | null = null;

/** Só para testes. */
export function __resetColetaCacheForTests(): void {
  cache = null;
}

function baseUrl(): string {
  return (process.env.CONSORCIO_COLETA_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

async function getJson(fetchImpl: typeof fetch, url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetchImpl(url, { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Allowlist: campos de lance (lance_medio_portal, historico_lance_livre...) nunca entram no snapshot.
function pickColetaFields(r: Record<string, unknown>): ColetaCredito {
  return {
    produto: r.produto,
    grupo: r.grupo,
    bem: r.bem,
    valor_credito: r.valor_credito,
    valor_credito_efetivo: r.valor_credito_efetivo ?? null,
    taxa_adm_pct: r.taxa_adm_pct,
    tipo_venda: r.tipo_venda,
    prazo_contratado: r.prazo_contratado,
    vagas: r.vagas,
    parcela: r.parcela,
  } as ColetaCredito;
}

function publicSnapshot(c: ColetaSnapshot): ColetaSnapshot {
  return { coletadoEm: c.coletadoEm, lastSuccessAt: c.lastSuccessAt, rows: c.rows };
}

/** Nunca lança: com erro devolve o último cache ou null. */
export async function getColetaSnapshot(opts: { fetchImpl?: typeof fetch; now?: () => number } = {}): Promise<ColetaSnapshot | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = (opts.now ?? Date.now)();
  const base = baseUrl();
  const total = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  try {
    const status = (await getJson(fetchImpl, `${base}/status`, AbortSignal.any([total, AbortSignal.timeout(STATUS_TIMEOUT_MS)]))) as {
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

    const body = (await getJson(fetchImpl, `${base}/ferramentas/coleta.json`, total)) as {
      coletado_em?: string;
      creditos?: Record<string, unknown>[];
    };
    if (!body || typeof body.coletado_em !== "string" || !Array.isArray(body.creditos)) throw new Error("coleta.json inválido");
    const rows = body.creditos.map(pickColetaFields);
    // Se o status aponta outra coleta que a do arquivo, só a do arquivo está provada pelas linhas.
    const provenSuccessAt = statusColetadoEm === body.coletado_em ? (lastSuccessAt ?? body.coletado_em) : body.coletado_em;
    cache = { coletadoEm: body.coletado_em, lastSuccessAt: provenSuccessAt, rows, fetchedAt: now };
    return publicSnapshot(cache);
  } catch (err) {
    console.error("[coleta-client] falha ao ler o site de grupos:", err instanceof Error ? err.message : "erro");
    return cache ? publicSnapshot(cache) : null;
  }
}
