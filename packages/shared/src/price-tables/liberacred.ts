import { z } from "zod";
import { DEFAULT_REDUCED_QUOTA_NOTICE, formatBRL } from "./consorcio.js";
import { isRealISODate } from "../libera-cred-resumption-helpers.js";
import { toISODateInTimeZone } from "../date.js";

export const liberaCredRowSchema = z.object({
  modelo: z.string().min(1),
  valor_base: z.number().positive().nullable(),
  entrada_pct: z.number().min(0).max(100).nullable(),
  valor_entrada: z.number().nonnegative().nullable(),
  parcelas: z.record(z.string().regex(/^\d+$/), z.number().positive()),
});
export type LiberaCredRow = z.infer<typeof liberaCredRowSchema>;

export const liberaCredExtractionSchema = z.object({
  programa: z.string(),
  vigente_em: z.string().nullable(),
  conditions_text: z.string(),
  rows: z.array(liberaCredRowSchema),
});
export type LiberaCredExtraction = z.infer<typeof liberaCredExtractionSchema>;

export const liberaCredDraftUpdateSchema = z.object({
  programa: z.string().min(1),
  vigente_em: z.string().refine(isRealISODate, { message: "Data de vigência inválida." }),
  conditions_text: z.string(),
  rows: z.array(liberaCredRowSchema).min(1),
  acknowledged_flags: z.array(z.string()),
});
export type LiberaCredDraftUpdate = z.infer<typeof liberaCredDraftUpdateSchema>;

export const consorcioRuleInputSchema = z.object({
  label: z.string().min(1),
  aliases: z.array(z.string()),
  site_bem: z.string().min(1),
  produto: z.string().min(1),
  observacao: z.string().nullable(),
  ativo: z.boolean(),
});
export type ConsorcioRuleInput = z.infer<typeof consorcioRuleInputSchema>;

export const REDUCED_NOTICE_PLACEHOLDERS_MESSAGE =
  "O aviso precisa conter os marcadores {credito_ate_contemplacao} e {credito_cheio}.";

export const priceTableSettingsSchema = z.object({
  consorcio_prazos: z.record(z.string(), z.array(z.number().int().positive())),
  consorcio_max_age_hours: z.number().int().min(1).max(168),
  reduced_quota_notice: z
    .string()
    .min(10)
    .refine((t) => t.includes("{credito_ate_contemplacao}") && t.includes("{credito_cheio}"), {
      message: REDUCED_NOTICE_PLACEHOLDERS_MESSAGE,
    }),
  liberacred_change_alert_pct: z.number().positive(),
});
export type PriceTableSettings = z.infer<typeof priceTableSettingsSchema>;

export const DEFAULT_PRICE_TABLE_SETTINGS: PriceTableSettings = {
  consorcio_prazos: { Motocicletas: [36, 48, 60, 72, 80] },
  consorcio_max_age_hours: 36,
  reduced_quota_notice: DEFAULT_REDUCED_QUOTA_NOTICE,
  liberacred_change_alert_pct: 15,
};

export function parseBrNumber(s: string | number): number | null {
  if (typeof s === "number") return Number.isFinite(s) ? s : null;
  let t = s.replace(/R\$|%|\s/g, "");
  if (!t) return null;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export interface LiberaCredFlag {
  id: string;
  level: "erro" | "alerta";
  modelo: string | null;
  message: string;
}

const rowKey = (r: LiberaCredRow) => `${r.modelo}:${r.entrada_pct ?? "-"}`;

export function checkLiberaCredDraft(
  draft: { vigente_em: string | null; rows: LiberaCredRow[] },
  previous: { vigente_em: string; rows: LiberaCredRow[] } | null,
  alertPct: number,
  todayISODate: string = toISODateInTimeZone(new Date()),
): LiberaCredFlag[] {
  const flags: LiberaCredFlag[] = [];

  if (!draft.vigente_em) {
    flags.push({ id: "sem-vigencia", level: "erro", modelo: null, message: "Não encontrei a data de vigência da tabela" });
  } else if (!isRealISODate(draft.vigente_em)) {
    flags.push({ id: "vigencia-invalida", level: "erro", modelo: null, message: `Data de vigência inválida (${draft.vigente_em})` });
  } else {
    if (draft.vigente_em > todayISODate) {
      flags.push({
        id: `vigencia-futura:${draft.vigente_em}`,
        level: "alerta",
        modelo: null,
        message: `Vigência no futuro (${draft.vigente_em}): a MarIAna só usa esta tabela a partir dessa data. Confira se a data está certa.`,
      });
    }
    if (previous && draft.vigente_em < previous.vigente_em) {
      flags.push({
        id: "vigencia-antiga",
        level: "alerta",
        modelo: null,
        message: `Vigência (${draft.vigente_em}) é mais antiga que a da tabela publicada (${previous.vigente_em})`,
      });
    }
  }

  for (const r of draft.rows) {
    const key = rowKey(r);
    if (r.valor_base != null && r.entrada_pct != null && r.valor_entrada != null) {
      const esperado = (r.valor_base * r.entrada_pct) / 100;
      if (Math.abs(esperado - r.valor_entrada) > 0.05) {
        flags.push({
          id: `entrada:${key}`,
          level: "erro",
          modelo: r.modelo,
          message: `Valor de entrada não bate com base × ${r.entrada_pct}% (esperado ${formatBRL(Math.round(esperado * 100) / 100)})`,
        });
      }
    }

    const values = [r.valor_base, r.valor_entrada, ...Object.values(r.parcelas)];
    if (values.some((v) => v != null && v <= 0)) {
      flags.push({ id: `valor-invalido:${key}`, level: "erro", modelo: r.modelo, message: "Há valor zerado ou negativo nesta linha" });
    }

    const ordered = Object.entries(r.parcelas)
      .map(([p, v]) => [Number(p), v] as const)
      .sort((a, b) => a[0] - b[0]);
    if (ordered.some((cur, i) => i > 0 && cur[1] >= ordered[i - 1][1])) {
      flags.push({ id: `parcela-ordem:${key}`, level: "erro", modelo: r.modelo, message: "A parcela não diminui conforme o prazo aumenta" });
    }
  }

  if (previous) {
    const prevByKey = new Map(previous.rows.map((r) => [rowKey(r), r]));
    for (const r of draft.rows) {
      const old = prevByKey.get(rowKey(r));
      if (!old) continue;
      for (const [prazo, novo] of Object.entries(r.parcelas)) {
        const antigo = old.parcelas[prazo];
        if (antigo == null || antigo <= 0) continue;
        const pct = (Math.abs(novo - antigo) / antigo) * 100;
        if (pct > alertPct) {
          flags.push({
            id: `variacao:${rowKey(r)}:${prazo}`,
            level: "alerta",
            modelo: r.modelo,
            message: `Parcela de ${prazo}x mudou ${pct.toFixed(0)}% (de ${formatBRL(antigo)} para ${formatBRL(novo)})`,
          });
        }
      }
    }
    const draftModels = new Set(draft.rows.map((r) => r.modelo));
    const seen = new Set<string>();
    for (const old of previous.rows) {
      if (draftModels.has(old.modelo) || seen.has(old.modelo)) continue;
      seen.add(old.modelo);
      flags.push({ id: `sumiu:${old.modelo}`, level: "alerta", modelo: old.modelo, message: "Modelo estava na tabela publicada e não aparece nesta" });
    }
  }

  return flags;
}
