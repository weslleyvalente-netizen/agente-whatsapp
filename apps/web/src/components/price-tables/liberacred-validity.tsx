import { toISODateInTimeZone } from "@aula-agente/shared";
import { formatDateBR, liberaCredValidity } from "@/lib/price-tables";

/** Validade para a MarIAna: conta do dia em que a tabela foi enviada ao CRM; publicar não renova. */
export function ValidityNote({
  vigenteEm,
  createdAt,
  maxAgeDays,
  today,
}: {
  vigenteEm: string | null;
  createdAt: string | null;
  maxAgeDays: number;
  today?: string;
}) {
  const v = liberaCredValidity(vigenteEm, createdAt, maxAgeDays, today ?? toISODateInTimeZone(new Date()));
  const warn = "text-amber-700 dark:text-amber-400";
  if (v.state === "invalida") return <p className={warn}>⚠ Sem data de vigência válida: a MarIAna não cota por esta tabela.</p>;
  if (v.state === "futura") {
    if (v.until && vigenteEm && vigenteEm > v.until) {
      return (
        <p className={warn}>
          ⚠ Esta tabela não vai valer: a vigência começa em {formatDateBR(vigenteEm)}, mas a validade ({maxAgeDays} dias contados do envio) termina em {formatDateBR(v.until)}. Confira a data ou envie a tabela de novo mais perto da vigência.
        </p>
      );
    }
    return (
      <p className={warn}>
        ⚠ Ainda não vale: a vigência começa em {formatDateBR(vigenteEm)}. Até lá a MarIAna não cota por esta tabela; depois, vale até {formatDateBR(v.until)}. Confira se a data está certa.
      </p>
    );
  }
  if (v.state === "vencida") {
    return (
      <p className={warn}>
        ⚠ Vencida para a MarIAna desde {formatDateBR(v.expiredSince)}: o limite é de {maxAgeDays} dias contados do envio da tabela. Ela não cota por esta tabela e oferece o consultor até você enviar e publicar uma tabela nova.
      </p>
    );
  }
  return <p className="text-muted-foreground">Vale para a MarIAna até {formatDateBR(v.until)} ({maxAgeDays} dias contados do envio da tabela).</p>;
}
