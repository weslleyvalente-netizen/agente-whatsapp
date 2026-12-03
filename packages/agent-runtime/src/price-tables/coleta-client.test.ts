import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { getColetaSnapshot, __resetColetaCacheForTests } from "./coleta-client.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, "../../../shared/src/price-tables/__fixtures__/coleta-2026-12-02.json"), "utf8"));
const withHistory = {
  ...fixture,
  creditos: fixture.creditos.map((c: object) => ({ ...c, historico_lance_livre: [{ x: 1 }] })),
};
const status = { state: "idle", last_success_at: "2026-12-02T11:14:00+00:00", coletado_em: fixture.coletado_em };

const json = (body: unknown, init: { status?: number; type?: string } = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": init.type ?? "application/json" },
  });

function router(handlers: { status: () => Response | Promise<Response>; coleta: () => Response | Promise<Response> }) {
  return vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith("/status")) return handlers.status();
    if (u.endsWith("/ferramentas/coleta.json")) return handlers.coleta();
    throw new Error("unexpected url " + u);
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

beforeEach(() => __resetColetaCacheForTests());

describe("getColetaSnapshot", () => {
  it("caminho feliz: devolve linhas sem histórico e lastSuccessAt do status", async () => {
    const f = router({ status: () => json(status), coleta: () => json(withHistory) });
    const snap = await getColetaSnapshot({ fetchImpl: f, now: () => 1_000 });
    expect(snap).not.toBeNull();
    expect(snap!.coletadoEm).toBe(fixture.coletado_em);
    expect(snap!.lastSuccessAt).toBe(status.last_success_at);
    expect(snap!.rows).toHaveLength(fixture.creditos.length);
    expect(snap!.rows.every((r) => !("historico_lance_livre" in r))).toBe(true);
  });

  it("linhas só trazem campos de ColetaCredito (sem lance)", async () => {
    const f = router({ status: () => json(status), coleta: () => json(withHistory) });
    const snap = await getColetaSnapshot({ fetchImpl: f });
    for (const r of snap!.rows) {
      expect(r).not.toHaveProperty("lance_medio_portal");
      expect(r).not.toHaveProperty("lance_min_ultimas_6_pct");
      expect(r).not.toHaveProperty("historico_lance_livre");
    }
    expect(Object.keys(snap!.rows[0]!).sort()).toEqual(
      ["bem","grupo","parcela","prazo_contratado","produto","taxa_adm_pct","tipo_venda","vagas","valor_credito","valor_credito_efetivo"],
    );
  });

  it("status mais novo que o arquivo: lastSuccessAt não passa do coletado_em do arquivo", async () => {
    const f = router({
      status: () => json({ coletado_em: "2026-12-03T11:00:00+00:00", last_success_at: "2026-12-03T11:05:00+00:00" }),
      coleta: () => json(fixture),
    });
    const snap = await getColetaSnapshot({ fetchImpl: f });
    expect(snap!.coletadoEm).toBe(fixture.coletado_em);
    expect(snap!.lastSuccessAt).toBe(fixture.coletado_em);
  });

  it("lastSuccessAt cai para coletado_em quando o status não traz last_success_at", async () => {
    const f = router({ status: () => json({ coletado_em: fixture.coletado_em }), coleta: () => json(fixture) });
    const snap = await getColetaSnapshot({ fetchImpl: f });
    expect(snap!.lastSuccessAt).toBe(fixture.coletado_em);
  });

  it("não rebaixa coleta.json enquanto coletado_em é igual e o cache tem menos de 15 min", async () => {
    const f = router({ status: () => json(status), coleta: () => json(fixture) });
    await getColetaSnapshot({ fetchImpl: f, now: () => 0 });
    await getColetaSnapshot({ fetchImpl: f, now: () => 60_000 });
    const coletaCalls = f.mock.calls.filter((c) => String(c[0]).endsWith("coleta.json"));
    expect(coletaCalls).toHaveLength(1);
    await getColetaSnapshot({ fetchImpl: f, now: () => 16 * 60_000 });
    expect(f.mock.calls.filter((c) => String(c[0]).endsWith("coleta.json"))).toHaveLength(2);
  });

  it("/status com 500 depois de um sucesso devolve o cache", async () => {
    const ok = router({ status: () => json(status), coleta: () => json(fixture) });
    await getColetaSnapshot({ fetchImpl: ok, now: () => 0 });
    const bad = router({ status: () => json("erro", { status: 500 }), coleta: () => json(fixture) });
    const snap = await getColetaSnapshot({ fetchImpl: bad, now: () => 20 * 60_000 });
    expect(snap).not.toBeNull();
    expect(snap!.rows.length).toBe(fixture.creditos.length);
  });

  it("descarta linhas com parcela, crédito, prazo ou vagas inválidos", async () => {
    const base = fixture.creditos[0];
    const bad = [
      { ...base, parcela: 0 },
      { ...base, parcela: "abc" },
      { ...base, parcela: null },
      { ...base, valor_credito: 0 },
      { ...base, prazo_contratado: -1 },
      { ...base, prazo_contratado: "60" },
      { ...base, vagas: -2 },
      { ...base, vagas: null },
      { ...base, parcela: Number.NaN },
      { ...base, tipo_venda: null },
      { ...base, bem: "" },
      { ...base, grupo: 123 },
      { ...base, produto: undefined },
      { ...base, taxa_adm_pct: "18" },
    ];
    const f = router({ status: () => json(status), coleta: () => json({ ...fixture, creditos: [...fixture.creditos, ...bad] }) });
    const snap = await getColetaSnapshot({ fetchImpl: f });
    expect(snap!.rows).toHaveLength(fixture.creditos.length);
    for (const r of snap!.rows) {
      expect(Number.isFinite(r.parcela) && r.parcela > 0).toBe(true);
      expect(Number.isFinite(r.valor_credito) && r.valor_credito > 0).toBe(true);
      expect(Number.isFinite(r.prazo_contratado) && r.prazo_contratado > 0).toBe(true);
      expect(Number.isFinite(r.vagas) && r.vagas >= 0).toBe(true);
    }
  });

  it("vagas 0 continua (bem sem vagas); efetivo 0 ou inválido vira linha normal", async () => {
    const base = { ...fixture.creditos[0], bem: "TESTE", valor_credito_efetivo: null };
    const extra = [
      { ...base, grupo: "Z1", vagas: 0 },
      { ...base, grupo: "Z2", valor_credito_efetivo: 0 },
      { ...base, grupo: "Z3", valor_credito_efetivo: "x" },
      { ...base, grupo: "Z4", valor_credito_efetivo: -5 },
    ];
    const f = router({ status: () => json(status), coleta: () => json({ ...fixture, creditos: [...fixture.creditos, ...extra] }) });
    const snap = await getColetaSnapshot({ fetchImpl: f });
    const mine = snap!.rows.filter((r) => r.bem === "TESTE");
    expect(mine.map((r) => r.grupo)).toEqual(["Z1", "Z2", "Z3", "Z4"]);
    expect(mine.find((r) => r.grupo === "Z1")!.vagas).toBe(0);
    for (const g of ["Z2", "Z3", "Z4"]) expect(mine.find((r) => r.grupo === g)!.valor_credito_efetivo).toBeNull();
  });

  it("primeira chamada com fetch que rejeita devolve null", async () => {
    const f = vi.fn(async () => {
      throw new DOMException("timeout", "TimeoutError");
    }) as unknown as typeof fetch;
    expect(await getColetaSnapshot({ fetchImpl: f })).toBeNull();
  });

  it("coleta.json devolvendo HTML devolve null sem lançar", async () => {
    const f = router({ status: () => json(status), coleta: () => json("<html>oops</html>", { type: "text/html" }) });
    expect(await getColetaSnapshot({ fetchImpl: f })).toBeNull();
  });
});
