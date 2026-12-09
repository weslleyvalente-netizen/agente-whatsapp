/** Regras puras da tela "Nova oportunidade" (número digitado, resultado da checagem e mensagem para o vendedor). */

export type NumberInspection =
  | { status: "ok"; phone: string; verified: boolean; contact: { id: string; name: string | null; phone: string } | null }
  | { status: "invalid_number" }
  | { status: "not_on_whatsapp" }
  | { status: "owned_by_other"; phone: string; owner_name: string | null; contact: { id: string; name: string | null; phone: string } }
  | { status: "has_open_opportunity"; phone: string; opportunity_id: string; contact: { id: string; name: string | null; phone: string } };

/** O que o vendedor digitou parece um telefone (só dígitos e máscara, ao menos 8 dígitos) e não um nome? */
export function looksLikePhone(query: string): boolean {
  const q = query.trim();
  return /^[\d\s()+\-.]+$/.test(q) && q.replace(/\D/g, "").length >= 8;
}

/** 556296504613 → (62) 9650-4613; 5562996504613 → (62) 99650-4613. Outros formatos voltam como vieram. */
export function formatBrPhone(digits: string): string {
  const d = digits.replace(/\D/g, "");
  const m = /^55(\d{2})(9?\d{4})(\d{4})$/.exec(d);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : digits;
}

export type InspectionView = { tone: "ok" | "warn" | "block"; text: string; canSubmit: boolean };

export function describeInspection(i: NumberInspection): InspectionView {
  switch (i.status) {
    case "invalid_number":
      return { tone: "block", text: "Número inválido. Informe DDD e telefone.", canSubmit: false };
    case "not_on_whatsapp":
      return { tone: "block", text: "Este número não está no WhatsApp.", canSubmit: false };
    case "owned_by_other":
      return { tone: "block", text: `Este cliente já está com ${i.owner_name ?? "outro vendedor"}. Peça ao gestor para passar o lead.`, canSubmit: false };
    case "has_open_opportunity":
      return { tone: "block", text: "Este cliente já tem um negócio aberto. Abra o card existente em vez de criar outro.", canSubmit: false };
    case "ok": {
      const shown = formatBrPhone(i.phone);
      const who = i.contact?.name ? `${i.contact.name} — ` : "";
      return i.verified
        ? { tone: "ok", text: `${who}${shown} está no WhatsApp.`, canSubmit: true }
        : { tone: "warn", text: `Não foi possível confirmar ${shown} no WhatsApp agora. Você pode continuar, mas confira o número.`, canSubmit: true };
    }
  }
}

/** Texto final depois de criar o negócio pelo número: avisa se a primeira mensagem não saiu. */
export function describeStartResult(message: "sent" | "failed" | "none"): { ok: boolean; text: string } {
  if (message === "failed") return { ok: false, text: "Negócio criado, mas a mensagem não foi enviada. Abra a conversa e envie de novo." };
  return { ok: true, text: message === "sent" ? "Negócio criado e mensagem enviada." : "Negócio criado." };
}
