"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { DEFAULT_REDUCED_QUOTA_NOTICE, formatBRL } from "@aula-agente/shared";
import {
  buildSettings, deleteRule, errMsg, formatDateTimeBR, formatDecimalBR, formatPrazos, getConsorcio, ruleWarning, saveSettings,
  type ConsorcioOverview, type RuleView,
} from "@/lib/price-tables";
import { ConsorcioRuleDialog } from "./consorcio-rule-dialog";
import { ConsorcioPreview } from "./consorcio-preview";

export function ConsorcioTab({ organizationId }: { organizationId: string }) {
  const [data, setData] = useState<ConsorcioOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ rule: RuleView | null; label: string } | null>(null);

  const [tick, setTick] = useState(0);
  const load = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let alive = true;
    getConsorcio(organizationId)
      .then((d) => { if (alive) { setData(d); setError(null); } })
      .catch((e) => { if (alive) setError(errMsg(e)); });
    return () => { alive = false; };
  }, [organizationId, tick]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data) return <Skeleton className="h-64 w-full" />;
  const { coleta, settings, rules, unmatched, bens } = data;

  async function remove(rule: RuleView) {
    if (!window.confirm(`Excluir a regra "${rule.label}"?`)) return;
    try {
      await deleteRule(organizationId, rule.id);
      toast.success("Regra excluída.");
      load();
    } catch (e) {
      toast.error(errMsg(e));
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><CardTitle>Coleta do site de grupos</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2 text-sm">
          {coleta ? (
            <>
              <Badge variant={coleta.stale ? "destructive" : "tonal"}>{coleta.stale ? "Desatualizada" : "Em dia"}</Badge>
              <span>Última coleta: {formatDateTimeBR(coleta.coletado_em)}</span>
              <span className="text-muted-foreground">· último sucesso: {formatDateTimeBR(coleta.last_success_at)}</span>
              {coleta.stale && <span className="text-destructive">O robô não atualiza há mais de {settings.consorcio_max_age_hours} h; a MarIAna não usa preço velho.</span>}
            </>
          ) : (
            <Badge variant="destructive">Sem coleta disponível</Badge>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Regras de modelo</CardTitle>
          <Button size="sm" onClick={() => setDialog({ rule: null, label: "" })}>+ Nova regra</Button>
        </CardHeader>
        <CardContent>
          {rules.length === 0 ? <p className="text-sm text-muted-foreground">Nenhuma regra cadastrada.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-muted-foreground"><th className="pr-3">Cliente pede</th><th className="pr-3">Usa o crédito de (site)</th><th className="pr-3">Plano</th><th className="pr-3">Ativo</th><th /></tr></thead>
                <tbody>
                  {rules.map((r) => {
                    const warn = ruleWarning(r);
                    const bem = bens.find((b) => b.bem === r.site_bem);
                    return (
                      <tr key={r.id} className="border-t align-top">
                        <td className="py-2 pr-3">{r.label}{r.aliases.length > 0 && <div className="text-xs text-muted-foreground">{r.aliases.join(", ")}</div>}</td>
                        <td className="py-2 pr-3">{r.site_bem}{bem && <span className="text-muted-foreground"> · {formatBRL(bem.valor_credito)}</span>}
                          {warn && <div><Badge variant="destructive">{warn}</Badge></div>}</td>
                        <td className="py-2 pr-3">{/TOP/.test(r.site_bem) ? "TOP" : "normal"}</td>
                        <td className="py-2 pr-3">{r.ativo ? "✓" : "—"}</td>
                        <td className="space-x-1 py-2 text-right whitespace-nowrap">
                          <Button size="sm" variant="outline" onClick={() => setDialog({ rule: r, label: r.label })}>Editar</Button>
                          <Button size="sm" variant="ghost" onClick={() => remove(r)}>Excluir</Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-4 text-sm">
            <p className="font-medium">Perguntados sem regra</p>
            {unmatched.length === 0 ? <p className="text-muted-foreground">Nada pendente.</p> : (
              <ul className="mt-1 flex flex-wrap gap-2">
                {unmatched.map((u) => (
                  <li key={u.text} className="flex items-center gap-1 rounded-md border px-2 py-1">
                    <span>{u.text} ({u.count}x)</span>
                    <Button size="sm" variant="link" onClick={() => setDialog({ rule: null, label: u.text })}>criar regra</Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CardContent>
      </Card>

      <SettingsCard organizationId={organizationId} settings={settings} onSaved={load} />
      <ConsorcioPreview organizationId={organizationId} rules={rules} />

      <ConsorcioRuleDialog
        organizationId={organizationId}
        open={dialog !== null}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        rule={dialog?.rule ?? null}
        initialLabel={dialog?.label ?? ""}
        bens={bens}
        onSaved={load}
      />
    </div>
  );
}

function SettingsCard({ organizationId, settings, onSaved }: { organizationId: string; settings: ConsorcioOverview["settings"]; onSaved: () => void }) {
  const products = Object.keys(settings.consorcio_prazos);
  const [prazos, setPrazos] = useState<Record<string, string>>(() => Object.fromEntries(products.map((p) => [p, formatPrazos(settings.consorcio_prazos[p])])));
  const [notice, setNotice] = useState(settings.reduced_quota_notice);
  const [maxAgeHours, setMaxAgeHours] = useState(String(settings.consorcio_max_age_hours));
  const [alertPct, setAlertPct] = useState(formatDecimalBR(settings.liberacred_change_alert_pct));
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (saving) return;
    const built = buildSettings({ prazos, maxAgeHours, alertPct, notice });
    if ("error" in built) { setFormError(built.error); toast.error(built.error); return; }
    setFormError(null);
    setSaving(true);
    try {
      await saveSettings(organizationId, built.settings);
      toast.success("Configurações salvas.");
      onSaved();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>Configurações das tabelas</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {products.map((p) => (
          <div key={p} className="space-y-1">
            <Label htmlFor={`prazos-${p}`}>Prazos exibidos ({p})</Label>
            <Input id={`prazos-${p}`} value={prazos[p] ?? ""} onChange={(e) => setPrazos({ ...prazos, [p]: e.target.value })} placeholder="36 48 60 72 80" />
          </div>
        ))}
        <div className="space-y-1">
          <Label htmlFor="reduced-notice">Aviso da cota com parcela reduzida</Label>
          <Textarea id="reduced-notice" rows={4} value={notice} onChange={(e) => setNotice(e.target.value)} />
          <p className="text-xs text-muted-foreground">
            Marcadores: <code>{"{credito_ate_contemplacao}"}</code> vira o crédito considerado até a contemplação e <code>{"{credito_cheio}"}</code> vira o crédito cheio do plano (em R$); <code>{"{percentual_ate_contemplacao}"}</code> (opcional) vira a parte do crédito cheio que vale até a contemplação (ex.: 70%), calculada pelos dois créditos.
          </p>
          <Button size="sm" variant="ghost" onClick={() => setNotice(DEFAULT_REDUCED_QUOTA_NOTICE)}>Restaurar texto padrão</Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="max-age-hours">Idade máxima da coleta (horas)</Label>
            <Input id="max-age-hours" inputMode="numeric" value={maxAgeHours} onChange={(e) => setMaxAgeHours(e.target.value)} />
            <p className="text-xs text-muted-foreground">Coleta mais velha que isso: a MarIAna não cota consórcio e oferece o consultor.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="alert-pct">Alerta de variação do Libera Cred (%)</Label>
            <Input id="alert-pct" inputMode="decimal" value={alertPct} onChange={(e) => setAlertPct(e.target.value)} />
            <p className="text-xs text-muted-foreground">Parcela que muda mais que isso contra a tabela vigente vira alerta na revisão.</p>
          </div>
        </div>
        {formError && <p className="text-sm text-destructive" role="alert">{formError}</p>}
        <Button onClick={save} disabled={saving}>{saving ? "Salvando…" : "Salvar"}</Button>
      </CardContent>
    </Card>
  );
}
