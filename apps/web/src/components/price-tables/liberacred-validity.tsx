import { toISODateInTimeZone } from "@aula-agente/shared";
import { formatDateBR, liberaCredValidity } from "@/lib/price-tables";

/** Validade para a MarIAna: conta da vigência do documento, nunca da publicação. */
export function ValidityNote({ vigenteEm, maxAgeDays, today }: { vigenteEm: string | null; maxAgeDays: number; today?: string }) {
  const v = liberaCredValidity(vigenteEm, maxAgeDays, today ?? toISODateInTimeZone(new Date()));
  if (v.expired) {
    return (
      <p className="text-amber-700 dark:text-amber-400">
        ⚠ Vencida para a MarIAna{v.until ? ` desde ${formatDateBR(v.until)}` : ""}: o limite é de {maxAgeDays} dias contados da vigência. Ela não cota por esta tabela e oferece o consultor até você publicar uma tabela com vigência mais recente.
      </p>
    );
  }
  return <p className="text-muted-foreground">Vale para a MarIAna até {formatDateBR(v.until)} ({maxAgeDays} dias contados da vigência).</p>;
}
