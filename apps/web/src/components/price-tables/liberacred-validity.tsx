import { liberaCredTableValidUntil, liberaCredUploadDate, toISODateInTimeZone, type LiberaCredValidityConfirmation } from "@aula-agente/shared";
import { formatDateBR, formatDateTimeBR, liberaCredValidity } from "@/lib/price-tables";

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

/** As três datas que definem a validade: a do documento, a do envio ao CRM e a de expiração para a MarIAna. */
export function ValidityDates({ vigenteEm, createdAt, maxAgeDays }: { vigenteEm: string | null; createdAt: string | null; maxAgeDays: number }) {
  const enviada = liberaCredUploadDate(createdAt);
  const expira = enviada ? liberaCredTableValidUntil(enviada, maxAgeDays) : null;
  return (
    <p className="text-muted-foreground">
      Data do documento (vigência): {formatDateBR(vigenteEm)} · Enviada ao CRM em: {formatDateBR(enviada)} · Expiração: vale para a MarIAna até {formatDateBR(expira)}
    </p>
  );
}

/** Registro da confirmação de validade feita ao publicar: quem, quando e o que foi confirmado. */
export function ValidityConfirmationRecord({ at, confirmation }: { at: string | null | undefined; confirmation: LiberaCredValidityConfirmation | null | undefined }) {
  if (!confirmation) return null;
  return (
    <p className="text-muted-foreground">
      Validade confirmada por {confirmation.confirmado_por_nome} em {formatDateTimeBR(at ?? null)}: tabela com vigência de {formatDateBR(confirmation.vigente_em)}, enviada em {formatDateBR(confirmation.enviada_em)}, válida até {formatDateBR(confirmation.vale_ate)}. Motivo: {confirmation.motivos.map((m) => m.message).join(" ")}
    </p>
  );
}
