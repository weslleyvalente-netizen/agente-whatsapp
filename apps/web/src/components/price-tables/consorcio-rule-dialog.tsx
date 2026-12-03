"use client";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatBRL, normalizeModelText } from "@aula-agente/shared";
import { createRule, errMsg, updateRule, type RuleView, type SiteBem } from "@/lib/price-tables";

interface Props {
  organizationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rule: RuleView | null;
  initialLabel: string;
  bens: SiteBem[];
  onSaved: () => void;
}

export function ConsorcioRuleDialog(props: Props) {
  // Remonta o formulário a cada abertura para começar sempre do estado certo.
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open && <RuleForm {...props} />}
    </Dialog>
  );
}

function RuleForm({ organizationId, onOpenChange, rule, initialLabel, bens, onSaved }: Props) {
  const [label, setLabel] = useState(rule?.label ?? initialLabel);
  const [aliases, setAliases] = useState((rule?.aliases ?? []).join("\n"));
  const [siteBem, setSiteBem] = useState(rule?.site_bem ?? "");
  const [produto, setProduto] = useState(rule?.produto ?? "");
  const [observacao, setObservacao] = useState(rule?.observacao ?? "");
  const [ativo, setAtivo] = useState(rule?.ativo ?? true);
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);

  const shown = useMemo(() => {
    const q = normalizeModelText(filter);
    return bens.filter((b) => !q || normalizeModelText(b.bem).includes(q) || normalizeModelText(b.produto).includes(q)).slice(0, 60);
  }, [bens, filter]);

  async function save() {
    if (!label.trim() || !siteBem || !produto) {
      toast.error("Preencha o nome do modelo e escolha o bem do site.");
      return;
    }
    const input = {
      label: label.trim(),
      aliases: aliases.split(/[\n,]+/).map((a) => a.trim()).filter(Boolean),
      site_bem: siteBem,
      produto,
      observacao: observacao.trim() || null,
      ativo,
    };
    setSaving(true);
    try {
      if (rule) await updateRule(organizationId, rule.id, input);
      else await createRule(organizationId, input);
      toast.success("Regra salva.");
      onSaved();
      onOpenChange(false);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>{rule ? "Editar regra" : "Nova regra"}</DialogTitle></DialogHeader>
      <div className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="rule-label">Cliente pede (nome do modelo)</Label>
          <Input id="rule-label" value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="rule-aliases">Outros jeitos de pedir (um por linha)</Label>
          <Textarea id="rule-aliases" rows={3} value={aliases} onChange={(e) => setAliases(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="rule-bem-filter">Usa o crédito de (bem do site de grupos)</Label>
          <p className="text-sm">{siteBem ? <>Escolhido: <strong>{siteBem}</strong></> : <span className="text-muted-foreground">Nenhum bem escolhido</span>}</p>
          <Input id="rule-bem-filter" placeholder="Pesquisar bem…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <ul className="max-h-48 overflow-y-auto rounded-md border" aria-label="Bens do site">
            {shown.length === 0 && <li className="p-2 text-sm text-muted-foreground">Nenhum bem encontrado.</li>}
            {shown.map((b) => (
              <li key={b.produto + b.bem}>
                <button
                  type="button"
                  className={`flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-sm hover:bg-muted ${b.bem === siteBem ? "bg-muted font-medium" : ""}`}
                  onClick={() => { setSiteBem(b.bem); setProduto(b.produto); }}
                >
                  <span>{b.bem} <span className="text-muted-foreground">· {formatBRL(b.valor_credito)}</span></span>
                  {b.top && <Badge variant="tonal">TOP</Badge>}
                </button>
              </li>
            ))}
          </ul>
          {produto && <p className="text-xs text-muted-foreground">Produto: {produto}</p>}
        </div>
        <div className="space-y-1">
          <Label htmlFor="rule-obs">Observação (opcional)</Label>
          <Textarea id="rule-obs" rows={2} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
        </div>
        <div className="flex items-center gap-2">
          <Switch checked={ativo} onCheckedChange={setAtivo} />
          <Label>Regra ativa</Label>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
        <Button onClick={save} disabled={saving}>{saving ? "Salvando…" : "Salvar"}</Button>
      </DialogFooter>
    </DialogContent>
  );
}
