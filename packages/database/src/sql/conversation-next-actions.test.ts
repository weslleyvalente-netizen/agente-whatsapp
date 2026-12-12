// packages/database/src/sql/conversation-next-actions.test.ts — tabela e funções da próxima ação agendada (migração 20261212120000)
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, seedOrg } from "./harness.js";

const MIGRATION = readFileSync(new URL("../../../../supabase/migrations/20261212120000_conversation_next_actions.sql", import.meta.url), "utf8");
let db: Awaited<ReturnType<typeof createTestDb>>;
let org: string; let conv: string; let m1: string; let m2: string;
const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;

async function seedConv(orgId: string) {
  const contact = (await q<{ id: string }>("insert into public.wa_contacts(organization_id) values ($1) returning id", [orgId]))[0].id;
  const c = (await q<{ id: string }>("insert into public.conversations(organization_id,contact_id) values ($1,$2) returning id", [orgId, contact]))[0].id;
  const a = (await q<{ id: string }>("insert into public.messages(organization_id,conversation_id,role,content) values ($1,$2,'agent','oi') returning id", [orgId, c]))[0].id;
  const b = (await q<{ id: string }>("insert into public.messages(organization_id,conversation_id,role,content) values ($1,$2,'agent','tudo bem?') returning id", [orgId, c]))[0].id;
  return { c, a, b };
}
const schedule = async (kind: string, anchor: string, due: string, o = org, c = conv) =>
  (await q<{ r: string | null }>("select public.schedule_next_action($1,$2,$3,$4,$5) as r", [o, c, kind, anchor, due]))[0].r;
const claim = (limit = 5, now = at(0), o = org) => q("select * from public.claim_due_next_actions($1,$2,$3)", [o, limit, now]);
const row = async (id: string) => (await q("select * from public.conversation_next_actions where id=$1", [id]))[0];

beforeEach(async () => {
  db = await createTestDb([]);
  await db.exec(MIGRATION);
  org = await seedOrg(db, { conversation_next_actions_enabled: true });
  ({ c: conv, a: m1, b: m2 } = await seedConv(org));
});

describe("desligado por padrão", () => {
  it("sem a flag, não agenda nem entrega nada", async () => {
    const off = await seedOrg(db, {}); const s = await seedConv(off);
    expect(await schedule("followup_1", s.a, at(-5), off, s.c)).toBeNull();
    expect((await q("select count(*)::int n from public.conversation_next_actions"))[0].n).toBe(0);
    expect(await claim(5, at(0), off)).toEqual([]);
  });
});

describe("schedule_next_action", () => {
  it("é idempotente por (conversa, tipo, âncora)", async () => {
    const a = await schedule("followup_1", m1, at(60)); const b = await schedule("followup_1", m1, at(120));
    expect(b).toBe(a);
    expect((await q("select count(*)::int n from public.conversation_next_actions"))[0].n).toBe(1);
  });
  it("não recria ação já encerrada para a mesma âncora (sem reenvio)", async () => {
    const id = (await schedule("followup_1", m1, at(-1)))!;
    await claim(); await q("select public.finish_next_action($1,$2,'done')", [org, id]);
    expect(await schedule("followup_1", m1, at(-1))).toBe(id);
    expect((await row(id)).state).toBe("done");
  });
  it("uma ativa por conversa: a nova substitui a pendente", async () => {
    const a = (await schedule("followup_1", m1, at(60)))!; const b = (await schedule("followup_2", m2, at(120)))!;
    expect(b).not.toBe(a);
    expect((await row(a)).state).toBe("cancelled"); expect((await row(a)).reason).toBe("replaced");
    expect((await row(b)).state).toBe("scheduled");
  });
  it("não agenda por cima de uma ação já tomada (claimed)", async () => {
    await schedule("followup_1", m1, at(-1)); await claim();
    expect(await schedule("followup_2", m2, at(60))).toBeNull();
  });
  it("recusa conversa de outra organização", async () => {
    const other = await seedOrg(db, { conversation_next_actions_enabled: true });
    await expect(schedule("followup_1", m1, at(1), other, conv)).rejects.toThrow(/organização/);
  });
  it("tipo inválido é rejeitado pela tabela", async () => {
    await expect(schedule("qualquer", m1, at(1))).rejects.toThrow();
  });
});

describe("cancel_next_actions", () => {
  it("cancela pendente e tomada, devolve a contagem, e libera nova agenda", async () => {
    const id = (await schedule("followup_1", m1, at(60)))!;
    expect((await q("select public.cancel_next_actions($1,$2,'cliente respondeu') as n", [org, conv]))[0].n).toBe(1);
    expect((await row(id)).state).toBe("cancelled");
    expect(await schedule("followup_2", m2, at(60))).not.toBeNull();
  });
  it("não mexe em ação já concluída", async () => {
    const id = (await schedule("followup_1", m1, at(-1)))!; await claim(); await q("select public.finish_next_action($1,$2,'done')", [org, id]);
    expect((await q("select public.cancel_next_actions($1,$2,'x') as n", [org, conv]))[0].n).toBe(0);
    expect((await row(id)).state).toBe("done");
  });
});

describe("claim_due_next_actions", () => {
  it("só entrega as vencidas, em ordem, respeitando o limite e o teto de 20", async () => {
    const convs = []; for (let i = 0; i < 25; i++) convs.push(await seedConv(org));
    for (let i = 0; i < 25; i++) await schedule("followup_1", convs[i].a, at(-60 + i), org, convs[i].c);
    await schedule("followup_1", m1, at(60)); // futura
    const first = await claim(3); expect(first).toHaveLength(3);
    expect(new Date(first[0].due_at).getTime()).toBeLessThanOrEqual(new Date(first[1].due_at).getTime());
    expect(await claim(999)).toHaveLength(20);
    expect(await claim(999)).toHaveLength(2); // 25 - 3 - 20, a futura segue agendada
  });
  it("marca claimed e conta a tentativa; a mesma ação não é entregue duas vezes", async () => {
    const id = (await schedule("followup_1", m1, at(-1)))!;
    const [got] = await claim(); expect(got.id).toBe(id); expect(got.attempts).toBe(1);
    expect(await claim()).toEqual([]);
  });
  it("devolve à fila a tomada há mais de 30 min (até 3 tentativas) e depois desiste", async () => {
    const id = (await schedule("followup_1", m1, at(-1)))!;
    for (let i = 1; i <= 3; i++) { expect((await claim(5, at(i * 40)))).toHaveLength(1); expect((await row(id)).attempts).toBe(i); }
    expect(await claim(5, at(200))).toEqual([]);
    expect((await row(id)).state).toBe("skipped"); expect((await row(id)).reason).toBe("max_attempts");
  });
});

describe("finish_next_action", () => {
  it("só encerra tomadas; estado inválido é recusado", async () => {
    const id = (await schedule("followup_1", m1, at(-1)))!;
    expect((await q("select public.finish_next_action($1,$2,'done') as r", [org, id]))[0].r).toBe(false); // ainda scheduled
    await claim();
    await expect(q("select public.finish_next_action($1,$2,'scheduled')", [org, id])).rejects.toThrow(/inválido/);
    expect((await q("select public.finish_next_action($1,$2,'skipped','takeover') as r", [org, id]))[0].r).toBe(true);
    expect((await row(id)).reason).toBe("takeover");
  });
});

describe("custo da consulta do worker", () => {
  it("usa o índice parcial de vencimento", async () => {
    await db.exec("SET enable_seqscan=off");
    const plan = (await q<{ "QUERY PLAN": string }>("explain select id from public.conversation_next_actions where state='scheduled' and due_at<=now() order by due_at limit 5")).map((r) => r["QUERY PLAN"]).join("\n");
    expect(plan).toContain("conversation_next_actions_due");
  });
});
