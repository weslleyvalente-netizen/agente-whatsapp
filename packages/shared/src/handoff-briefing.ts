import { z } from "zod";
import type { ConversationQualification } from "./types/conversation-qualification.js";

// Resumo estruturado da transferência ao vendedor (requestHuman). Texto puro dentro de handoff_events.resumo:
// nenhuma coluna nova, e as telas que já mostram o resumo continuam funcionando. Informação desconhecida nunca é
// presumida: campo ausente, vazio ou "não sei" sai como "Não informado".

export const NAO_INFORMADO = "Não informado";
export const BRIEFING_FIELD_MAX = 300;

export const HANDOFF_MODALIDADES = ["consorcio", "financiamento", "libera_cred", "carta_contemplada", "a_vista", "nao_informado"] as const;
export type HandoffModalidade = (typeof HANDOFF_MODALIDADES)[number];

const MODALIDADE_LABELS: Record<HandoffModalidade, string> = {
  consorcio: "Consórcio",
  financiamento: "Financiamento",
  libera_cred: "Libera Cred",
  carta_contemplada: "Carta contemplada",
  a_vista: "À vista",
  nao_informado: NAO_INFORMADO,
};

export const handoffBriefingSchema = z.object({
  bem_desejado: z.string().optional().describe("Moto/veículo que o cliente quer (modelo, se souber). Só o que o cliente disse."),
  objetivo_compra: z.string().optional().describe("Para que o cliente quer o bem (trabalho, dia a dia, troca, primeira moto…)."),
  urgencia_cliente: z.string().optional().describe("Quando o cliente diz que precisa do bem, nas palavras dele."),
  capacidade_mensal: z.string().optional().describe("Quanto o cliente diz que cabe por mês."),
  valor_entrada_ou_lance: z.string().optional().describe("Valor que o cliente tem guardado para entrada ou lance."),
  principal_objecao: z.string().optional().describe("Principal dúvida ou objeção que o cliente levantou."),
  outros_decisores: z.string().optional().describe("Se outra pessoa participa da decisão (esposa, sócio…)."),
  modalidade_recomendada: z.enum(HANDOFF_MODALIDADES).optional().describe("Modalidade que melhor atende ao que o cliente contou."),
  proxima_acao: z.string().optional().describe("O que o vendedor deve fazer a seguir."),
});
export type HandoffBriefing = z.infer<typeof handoffBriefingSchema>;

const EMPTY_MARKERS = new Set(["", "-", "--", "n/a", "na", "nao sei", "nao informado", "nao informou", "desconhecido", "indefinido", "nenhum", "nenhuma", "?"]);
// Variações de "não sei" / "sem informação" ("não sabe ainda", "não definiu", "sem informação do cliente"…).
const EMPTY_PREFIX = /^(nao (sei|sabe|sabemos|definiu|definido|definida|mencionou|informou|informad[oa])\b|sem informacao\b)/;

function normalize(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[.\s]+$/g, "").trim();
}

function clean(value: unknown): string {
  if (typeof value !== "string") return NAO_INFORMADO;
  const oneLine = value.replace(/\s*[\r\n]+\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  const norm = normalize(oneLine);
  if (EMPTY_MARKERS.has(norm) || EMPTY_PREFIX.test(norm)) return NAO_INFORMADO;
  // Corta por caractere (não por unidade UTF-16): nunca deixa metade de um emoji, que o Postgres recusaria e derrubaria o handoff.
  const chars = Array.from(oneLine);
  return chars.length > BRIEFING_FIELD_MAX ? chars.slice(0, BRIEFING_FIELD_MAX).join("").trimEnd() : oneLine;
}

/** Texto final gravado em handoff_events.resumo. Sem briefing: devolve o resumo curto como antes. */
export function formatHandoffBriefing(briefing: HandoffBriefing | undefined | null, resumo: string): string {
  const situacao = resumo.replace(/\s*[\r\n]+\s*/g, " ").trim();
  if (!briefing) return resumo;
  const modalidade = briefing.modalidade_recomendada ? MODALIDADE_LABELS[briefing.modalidade_recomendada] : NAO_INFORMADO;
  return [
    `Situação: ${situacao || NAO_INFORMADO}`,
    `Bem desejado: ${clean(briefing.bem_desejado)}`,
    `Objetivo da compra: ${clean(briefing.objetivo_compra)}`,
    `Urgência do cliente: ${clean(briefing.urgencia_cliente)}`,
    `Capacidade mensal: ${clean(briefing.capacidade_mensal)}`,
    `Entrada/lance disponível: ${clean(briefing.valor_entrada_ou_lance)}`,
    `Principal objeção: ${clean(briefing.principal_objecao)}`,
    `Outros decisores: ${clean(briefing.outros_decisores)}`,
    `Modalidade mais adequada: ${modalidade}`,
    `Próxima ação recomendada: ${clean(briefing.proxima_acao)}`,
  ].join("\n");
}

const URGENCY_LABELS: Record<string, string> = { immediate: "Imediata", this_week: "Esta semana", flexible: "Flexível" };

function brl(n: number): string {
  return `R$ ${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)}`;
}

type QualificationFacts = Pick<ConversationQualification,
  "product_model" | "product_interest" | "usage_purpose" | "urgency" | "down_payment_amount" | "bid_amount" | "target_installment_amount">;

const blank = (v: unknown) => clean(v) === NAO_INFORMADO;

/**
 * Completa com FATOS já registrados na conversa (qualificação) só o que a IA deixou em branco; o que a IA informou
 * prevalece. A modalidade nunca é deduzida do tipo de atendimento.
 */
export function fillBriefingFromQualification(briefing: HandoffBriefing, q: QualificationFacts | null | undefined): HandoffBriefing {
  if (!q) return briefing;
  const out: HandoffBriefing = { ...briefing };
  const bem = q.product_model?.trim() || q.product_interest?.trim();
  if (blank(out.bem_desejado) && bem) out.bem_desejado = bem;
  if (blank(out.objetivo_compra) && q.usage_purpose?.trim()) out.objetivo_compra = q.usage_purpose.trim();
  if (blank(out.urgencia_cliente) && q.urgency && URGENCY_LABELS[q.urgency]) out.urgencia_cliente = URGENCY_LABELS[q.urgency];
  if (blank(out.capacidade_mensal) && q.target_installment_amount != null && q.target_installment_amount > 0) out.capacidade_mensal = `${brl(q.target_installment_amount)} por mês`;
  if (blank(out.valor_entrada_ou_lance)) {
    const parts: string[] = [];
    if (q.down_payment_amount != null && q.down_payment_amount > 0) parts.push(`Entrada: ${brl(q.down_payment_amount)}`);
    if (q.bid_amount != null && q.bid_amount > 0) parts.push(`${parts.length ? "lance" : "Lance"}: ${brl(q.bid_amount)}`);
    if (parts.length) out.valor_entrada_ou_lance = parts.join("; ");
  }
  return out;
}
