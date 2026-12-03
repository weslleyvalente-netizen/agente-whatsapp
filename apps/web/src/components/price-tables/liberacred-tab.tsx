"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  archiveTable, countModelos, createManualDraft, defaultManualPrograma, errMsg, formatDateBR, formatDateTimeBR, importLiberaCredPdf,
  listLiberaCred, type LiberaCredTable,
} from "@/lib/price-tables";
import { LiberaCredReview } from "./liberacred-review";
import { ValidityConfirmationRecord, ValidityDates, ValidityNote } from "./liberacred-validity";

const STATUS: Record<LiberaCredTable["status"], string> = { draft: "Rascunho", published: "Vigente", archived: "Arquivada" };

export function LiberaCredTab({ organizationId }: { organizationId: string }) {
  const [tables, setTables] = useState<LiberaCredTable[] | null>(null);
  const [maxAgeDays, setMaxAgeDays] = useState(30);
  const [error, setError] = useState<string | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [programa, setPrograma] = useState("");
  const [creating, setCreating] = useState(false);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [tick, setTick] = useState(0);
  const load = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let alive = true;
    listLiberaCred(organizationId)
      .then((r) => { if (alive) { setTables(r.tables); if (r.max_age_days) setMaxAgeDays(r.max_age_days); setError(null); } })
      .catch((e) => { if (alive) setError(errMsg(e)); });
    return () => { alive = false; };
  }, [organizationId, tick]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!tables) return <Skeleton className="h-64 w-full" />;

  const published = tables.filter((t) => t.status === "published");
  const drafts = tables.filter((t) => t.status === "draft");
  const history = tables.filter((t) => t.status !== "draft");
  const reviewing = tables.find((t) => t.id === reviewId) ?? null;

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { toast.error("Arquivo maior que 20 MB"); return; }
    setUploading(true);
    try {
      const t = await importLiberaCredPdf(organizationId, file);
      toast.success("PDF lido. Revise os valores antes de publicar.");
      load();
      setReviewId(t.id);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function openManual() {
    setPrograma(defaultManualPrograma(published));
    setManualOpen(true);
  }

  async function createManual() {
    if (creating) return;
    setCreating(true);
    try {
      const t = await createManualDraft(organizationId, programa.trim());
      setManualOpen(false);
      load();
      setReviewId(t.id);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setCreating(false);
    }
  }

  async function archive(t: LiberaCredTable) {
    if (archivingId) return;
    const ok = window.confirm(
      `Arquivar a tabela "${t.programa}" (tabela de ${formatDateBR(t.vigente_em)})?\n\nA MarIAna para de cotar o Libera Cred por esta tabela. Se não houver outra vigente, ela não informa valores do Libera Cred e oferece o consultor.`,
    );
    if (!ok) return;
    setArchivingId(t.id);
    try {
      await archiveTable(organizationId, t.id);
      toast.success("Tabela arquivada.");
      load();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setArchivingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle>Tabelas vigentes</CardTitle>
          <div className="flex gap-2">
            <input ref={fileRef} type="file" accept="application/pdf" className="hidden" aria-label="Arquivo PDF" onChange={(e) => onFile(e.target.files?.[0])} />
            <Button size="sm" disabled={uploading} onClick={() => fileRef.current?.click()}>{uploading ? "Lendo o PDF…" : "Subir PDF novo"}</Button>
            <Button size="sm" variant="outline" onClick={openManual}>Criar tabela à mão</Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {published.length === 0 && <p className="text-muted-foreground">Nenhuma tabela publicada. A MarIAna não responde valores do Libera Cred até haver uma.</p>}
          {published.map((t) => (
            <div key={t.id} className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p>
                  <strong>{t.programa}</strong>: tabela de {formatDateBR(t.vigente_em)} · publicada em {formatDateTimeBR(t.published_at)} · {countModelos(t.rows)} modelos
                </p>
                <ValidityDates vigenteEm={t.vigente_em} createdAt={t.created_at} maxAgeDays={maxAgeDays} />
                <ValidityNote vigenteEm={t.vigente_em} createdAt={t.created_at} maxAgeDays={maxAgeDays} />
                <ValidityConfirmationRecord at={t.validity_confirmed_at} confirmation={t.validity_confirmation} />
              </div>
              <Button size="sm" variant="ghost" disabled={archivingId !== null} onClick={() => archive(t)}>
                {archivingId === t.id ? "Arquivando…" : "Arquivar"}
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>

      {drafts.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Rascunhos</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {drafts.map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-2 rounded-md border p-2">
                <span>{t.programa} · vigência {formatDateBR(t.vigente_em)} · criado em {formatDateTimeBR(t.created_at)}</span>
                <Button size="sm" variant="outline" onClick={() => setReviewId(t.id)}>Revisar</Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {reviewing && reviewing.status === "draft" && (
        <LiberaCredReview
          maxAgeDays={maxAgeDays}
          key={reviewing.id}
          organizationId={organizationId}
          table={reviewing}
          published={published}
          allTables={tables}
          onChanged={(saved) => setTables((cur) => cur?.map((t) => (t.id === saved.id ? saved : t)) ?? cur)}
          onPublished={() => { setReviewId(null); load(); }}
          onClose={() => setReviewId(null)}
        />
      )}

      <Card>
        <CardHeader><CardTitle>Histórico</CardTitle></CardHeader>
        <CardContent className="space-y-1 text-sm">
          {history.length === 0 && <p className="text-muted-foreground">Sem versões anteriores.</p>}
          {history.map((t) => (
            <div key={t.id} className="space-y-0.5">
              <div className="flex items-center gap-2">
                <Badge variant={t.status === "published" ? "tonal" : "secondary"}>{STATUS[t.status]}</Badge>
                <span>{t.programa} · {formatDateBR(t.vigente_em)}</span>
              </div>
              <div className="text-xs">
                <ValidityDates vigenteEm={t.vigente_em} createdAt={t.created_at} maxAgeDays={maxAgeDays} />
                <ValidityConfirmationRecord at={t.validity_confirmed_at} confirmation={t.validity_confirmation} />
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Dialog open={manualOpen} onOpenChange={setManualOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Criar tabela à mão</DialogTitle></DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="manual-programa">Nome do programa</Label>
            <Input id="manual-programa" value={programa} onChange={(e) => setPrograma(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setManualOpen(false)}>Cancelar</Button>
            <Button disabled={!programa.trim() || creating} onClick={createManual}>{creating ? "Criando…" : "Criar rascunho"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
