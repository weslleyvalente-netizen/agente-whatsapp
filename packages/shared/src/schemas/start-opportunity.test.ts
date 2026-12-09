import { describe, expect, it } from "vitest";
import { createOpportunitySchema, startOpportunitySchema } from "./opportunity.js";

const base = { operation: "consortium", stage: "interest_received", owner_id: "6f1b8c5e-1c1b-4b0e-9d2a-3a5b6c7d8e90", next_action: "Ligar", next_action_due_date: "2026-12-10" };

describe("startOpportunitySchema", () => {
  it("aceita número digitado, nome e primeira mensagem opcionais", () => {
    const r = startOpportunitySchema.safeParse({ ...base, phone: "(62) 99650-4613", contact_name: " Alan ", first_message: " Oi, Alan! " });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toMatchObject({ contact_name: "Alan", first_message: "Oi, Alan!" });
  });
  it("não exige contact_id e aceita sem nome nem mensagem", () => {
    expect(startOpportunitySchema.safeParse({ ...base, phone: "62996504613" }).success).toBe(true);
  });
  it("rejeita número curto e estágio que não existe no funil", () => {
    expect(startOpportunitySchema.safeParse({ ...base, phone: "123" }).success).toBe(false);
    expect(startOpportunitySchema.safeParse({ ...base, phone: "62996504613", stage: "nao_existe" }).success).toBe(false);
  });
  it("o schema de criação com contato continua exigindo contact_id", () => {
    expect(createOpportunitySchema.safeParse(base).success).toBe(false);
  });
});
