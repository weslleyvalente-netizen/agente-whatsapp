import { toISODateInTimeZone } from "@aula-agente/shared";
import { formatDateBR, liberaCredValidity } from "@/lib/price-tables";

/** Validade para a MarIAna: conta da vigência do documento, nunca da publicação. */
export function ValidityNote({ vigenteEm, maxAgeDays, today }: { vigenteEm: string | null; maxAgeDays: number; today?: string }) {
  const v = liberaCredValidity(vigenteEm, maxAgeDays, today ?? toISODateInTimeZone(new Date()));
  const warn = "text-amber-700 dark:text-amber-400";
  if (v.state === "invalida") return <p className={warn}>⚠ Sem data de vigência válida: a MarIAna não cota por esta tabela.</p>;
  if (v.state === "futura") {
    return <p className={warn}>⚠ Ainda não vale: a vigência começa em {formatDateBR(vigenteEm)}. Até lá a MarIAna não cota por esta tabela. Confira se a data está certa.</p>;
  }
  if (v.state === "vencida") {
    return (
      <p className={warn}>
        ⚠ Vencida para a MarIAna desde {formatDateBR(v.expiredSince)}: o limite é de {maxAgeDays} dias contados da vigência. Ela não cota por esta tabela e oferece o consultor até você publicar uma tabela com vigência mais recente.
      </p>
    );
  }
  return <p className="text-muted-foreground">Vale para a MarIAna até {formatDateBR(v.until)} ({maxAgeDays} dias contados da vigência).</p>;
}
