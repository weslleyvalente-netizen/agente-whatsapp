"use client";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { liberaCredValidityCheck, type LiberaCredDraftUpdate, type LiberaCredFlag } from "@aula-agente/shared";
import {
  canPublish, errMsg, formatDateBR, formatDecimalBR, getTablePdfUrl, parseDecimal, programaWarning, publishBlockers, publishDraft, saveDraft,
  type LiberaCredTable,
} from "@/lib/price-tables";
import { ValidityDates, ValidityNote } from "./liberacred-validity";
import { LiberaCredGrid, type RowForm } from "./liberacred-grid";

const toForm = (t: LiberaCredTable): RowForm[] =>
  t.rows.map((r) => ({
    modelo: r.modelo,
    valor_base: formatDecimalBR(r.valor_base),
    entrada_pct: formatDecimalBR(r.entrada_pct),
    valor_entrada: formatDecimalBR(r.valor_entrada),
    parcelas: Object.fromEntries(Object.entries(r.parcelas).map(([k, v]) => [k, formatDecimalBR(v)])),
  }));

const prazosOf = (rows: RowForm[], extra: string[]) =>
  [...new Set([...rows.flatMap((r) => Object.keys(r.parcelas)), ...extra])].sort((a, b) => Number(a) - Number(b));

interface Props {
  organizationId: string;
  table: LiberaCredTable;
  /** Limite de validade (dias contados do envio da tabela ao CRM) usado pela MarIAna. */
  maxAgeDays?: number;
  /** Tabelas vigentes agora, para sugerir o programa e avisar quando esta vai ficar vigente junto. */
  published: LiberaCredTable[];
  /** Todas as tabelas (vigentes e arquivadas), para detectar reenvio da mesma vigência. */
  allTables?: LiberaCredTable[];
  onChanged: (t: LiberaCredTable) => void;
  onPublished: () => void;
  onClose: () => void;
}

export function LiberaCredReview({ organizationId, table, published, allTables = published, maxAgeDays = 30, onChanged, onPublished, onClose }: Props) {
  const [rows, setRows] = useState<RowForm[]>(() => toForm(table));
  const [extraPrazos, setExtraPrazos] = useState<string[]>([]);
  const [conditions, setConditions] = useState(table.conditions_text);
  const [vigente, setVigente] = useState(table.vigente_em ?? "");
  const [programa, setPrograma] = useState(table.programa);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [validadeConfirmada, setValidadeConfirmada] = useState(false);

  useEffect(() => {
    if (!table.source_pdf_path) return;
    let alive = true;
    getTablePdfUrl(organizationId, table.id).then((r) => alive && setPdfUrl(r.url)).catch((e) => toast.error(errMsg(e)));
    return () => { alive = false; };
  }, [organizationId, table.id, table.source_pdf_path]);

  const prazos = useMemo(() => prazosOf(rows, extraPrazos), [rows, extraPrazos]);
  const acknowledged = useMemo(() => new Set(table.acknowledged_flags), [table.acknowledged_flags]);
  const blockers = publishBlockers(table);
  // Vigência antiga ou reenvio da mesma vigência: publicar exige a confirmação explícita do gestor (sobre o que está salvo).
  const validade = liberaCredValidityCheck(table, allTables, maxAgeDays);
  const precisaConfirmar = validade.motivos.length > 0;
  const motivosKey = validade.motivos.map((m) => m.id).join("|");
  useEffect(() => { setValidadeConfirmada(false); }, [table.vigente_em, table.programa, motivosKey]);
  const warnPrograma = programaWarning(programa, published);
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setDirty(true); };

  function buildPayload(ack: string[]): LiberaCredDraftUpdate | null {
    const num = (s: string) => (s.trim() === "" ? null : parseDecimal(s));
    const out = [];
    for (const r of rows) {
      const parcelas: Record<string, number> = {};
      for (const [k, v] of Object.entries(r.parcelas)) {
        if (v.trim() === "") continue;
        const n = parseDecimal(v);
        if (n == null || n <= 0) { toast.error(`Parcela ${k}x de "${r.modelo || "sem nome"}" inválida.`); return null; }
        parcelas[k] = n;
      }
      const vals = [r.valor_base, r.entrada_pct, r.valor_entrada].map(num);
      if ([r.valor_base, r.entrada_pct, r.valor_entrada].some((s, i) => s.trim() !== "" && vals[i] == null)) { toast.error(`Número inválido na linha "${r.modelo || "sem nome"}".`); return null; }
      if (!r.modelo.trim()) { toast.error("Toda linha precisa de modelo."); return null; }
      out.push({ modelo: r.modelo.trim(), valor_base: vals[0], entrada_pct: vals[1], valor_entrada: vals[2], parcelas });
    }
    if (out.length === 0) { toast.error("Adicione ao menos uma linha."); return null; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(vigente)) { toast.error("Informe a data de vigência."); return null; }
    if (!programa.trim()) { toast.error("Informe o nome do programa."); return null; }
    return { programa: programa.trim(), vigente_em: vigente, conditions_text: conditions, rows: out, acknowledged_flags: ack };
  }

  async function save(ack: string[] = table.acknowledged_flags) {
    const payload = buildPayload(ack);
    if (!payload) return false;
    setBusy(true);
    try {
      const saved = await saveDraft(organizationId, table.id, payload);
      onChanged(saved);
      setRows(toForm(saved));
      setExtraPrazos([]);
      setDirty(false);
      toast.success("Rascunho salvo e conferido.");
      return true;
    } catch (e) {
      toast.error(errMsg(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function acknowledge(flag: LiberaCredFlag) {
    // Alertas só são reconhecidos sobre o que está salvo: salva a grade junto.
    await save([...new Set([...table.acknowledged_flags, flag.id])]);
  }

  async function publish() {
    setBusy(true);
    try {
      await publishDraft(organizationId, table.id, precisaConfirmar && validadeConfirmada);
      toast.success("Tabela publicada.");
      onPublished();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  function addPrazo() {
    const v = window.prompt("Novo prazo (em meses):");
    if (!v) return;
    if (!/^\d+$/.test(v.trim()) || Number(v) <= 0) { toast.error("Prazo inválido."); return; }
    setExtraPrazos([...extraPrazos, String(Number(v))]);
    setDirty(true);
  }

  const globalFlags = table.extraction_flags.filter((f) => f.modelo == null);
  const rowFlags = table.extraction_flags.filter((f) => f.modelo != null);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>Revisão (rascunho)</CardTitle>
        <Button size="sm" variant="ghost" onClick={onClose}>Fechar</Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className={`grid gap-4 ${pdfUrl ? "lg:grid-cols-2" : ""}`}>
          {pdfUrl && <iframe title="PDF original" src={pdfUrl} className="h-[32rem] w-full rounded-md border" />}
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="lc-programa">Programa</Label>
                <Input id="lc-programa" list="lc-programas-vigentes" value={programa} onChange={(e) => edit(setPrograma)(e.target.value)} />
                <datalist id="lc-programas-vigentes">
                  {[...new Set(published.map((t) => t.programa))].map((p) => <option key={p} value={p} />)}
                </datalist>
                <p className="text-xs text-muted-foreground">Use o mesmo nome da tabela vigente para substituí-la ao publicar.</p>
              </div>
              <div className="space-y-1"><Label htmlFor="lc-vigente">Vigente em</Label><Input id="lc-vigente" type="date" value={vigente} onChange={(e) => edit(setVigente)(e.target.value)} />{vigente && <div className="text-xs"><ValidityDates vigenteEm={vigente} createdAt={table.created_at} maxAgeDays={maxAgeDays} /><ValidityNote vigenteEm={vigente} createdAt={table.created_at} maxAgeDays={maxAgeDays} /></div>}</div>
            </div>
            <LiberaCredGrid rows={rows} prazos={prazos} flags={rowFlags} acknowledged={acknowledged} disabled={busy} onChange={edit(setRows)} onAddPrazo={addPrazo} />
          </div>
        </div>

        <div className="space-y-1">
          <Label htmlFor="lc-conditions">Condições (rodapé)</Label>
          <Textarea id="lc-conditions" rows={4} value={conditions} onChange={(e) => edit(setConditions)(e.target.value)} />
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">Conferências automáticas</p>
          {table.extraction_flags.length === 0 && <p className="text-sm text-muted-foreground">Nenhum alerta.</p>}
          {[...globalFlags, ...rowFlags].map((f) => {
            const done = f.level === "alerta" && acknowledged.has(f.id);
            return (
              <div key={f.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
                <Badge variant={f.level === "erro" ? "destructive" : done ? "secondary" : "outline"}>{f.level === "erro" ? "Erro" : done ? "Confirmado" : "Alerta"}</Badge>
                <span className="flex-1">{f.modelo ? `${f.modelo}: ` : ""}{f.message}</span>
                {f.level === "alerta" && !done && <Button size="sm" variant="outline" disabled={busy} onClick={() => acknowledge(f)}>está certo assim</Button>}
                {f.level === "erro" && <span className="text-xs text-muted-foreground">corrija na grade</span>}
              </div>
            );
          })}
        </div>

        {warnPrograma && <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm dark:bg-amber-950/30" role="status">{warnPrograma}</p>}

        {precisaConfirmar && (
          <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:bg-amber-950/30" role="status">
            <p className="font-medium">Confirmação de validade antes de publicar</p>
            {validade.motivos.map((m) => <p key={m.id}>{m.message}</p>)}
            <ValidityDates vigenteEm={table.vigente_em} createdAt={table.created_at} maxAgeDays={maxAgeDays} />
            <label className="flex items-start gap-3">
              <input type="checkbox" className="mt-1 size-4 shrink-0" checked={validadeConfirmada} disabled={busy || dirty} onChange={(e) => setValidadeConfirmada(e.target.checked)} />
              <span>Confirmo que esta ainda é a tabela oficial atual do banco e que a MarIAna pode cotar por ela até {formatDateBR(validade.vale_ate)}.</span>
            </label>
            <p className="text-xs text-muted-foreground">Fica registrado quem confirmou, quando e qual tabela.</p>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {dirty && <span className="text-sm text-amber-600">Alterações não salvas: salve para refazer as conferências.</span>}
          {!dirty && blockers.length > 0 && <span className="text-sm text-muted-foreground">Para publicar: {blockers.join(" ")}</span>}
          <Button variant="outline" disabled={busy || !dirty} onClick={() => save()}>Salvar e conferir</Button>
          <Button disabled={busy || dirty || !canPublish(table) || (precisaConfirmar && !validadeConfirmada)} onClick={publish}>Publicar</Button>
        </div>
      </CardContent>
    </Card>
  );
}
