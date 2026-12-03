// Migração 20261203120000 (tabelas de preço): só o arquivo, nunca aplicado aqui. Este teste roda num Postgres em memória
// com stubs mínimos de auth, storage e ai_usage_events e prova que a semente de regras não recria o que o dono apagou.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./harness.js";

const M = readFileSync(new URL("../../../../supabase/migrations/20261203120000_price_tables.sql", import.meta.url), "utf8");
const ORG = "cf01d00d-77f9-42bf-afd7-f22819f201c8";
type Db = Awaited<ReturnType<typeof createTestDb>>;
let db: Db;
const q = async (sql: string, p: unknown[] = []) => (await db.query<any>(sql, p)).rows;
const count = async () => (await q("select count(*)::int n from public.consorcio_model_rules where organization_id = $1", [ORG]))[0].n;

beforeEach(async () => {
  db = await createTestDb([]);
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE IF NOT EXISTS public.ai_usage_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text NOT NULL,
      CONSTRAINT ai_usage_events_source_check CHECK (source IN ('playground')));
  `);
  await q("insert into public.organizations(id) values ($1)", [ORG]);
});

describe("migração das tabelas de preço", () => {
  it("cria as 5 tabelas com RLS ligada e semeia as 23 regras", async () => {
    await db.exec(M);
    const rls = await q(
      "select relname, relrowsecurity from pg_class where relname in ('consorcio_model_rules','price_table_settings','consorcio_unmatched_queries','liberacred_tables','liberacred_rows') order by 1",
    );
    expect(rls).toHaveLength(5);
    expect(rls.every((r: any) => r.relrowsecurity)).toBe(true);
    expect(await count()).toBe(23);
  });

  it("rodar de novo não recria regras que o dono apagou (semente só entra se a organização não tem regras)", async () => {
    await db.exec(M);
    await q("delete from public.consorcio_model_rules where organization_id = $1 and label in ('Factor 150 ED', 'Neos')", [ORG]);
    expect(await count()).toBe(21);
    await db.exec(M);
    expect(await count()).toBe(21);
    expect(await q("select 1 from public.consorcio_model_rules where label = 'Factor 150 ED'")).toEqual([]);
  });
});
