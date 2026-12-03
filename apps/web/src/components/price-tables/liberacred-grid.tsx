"use client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { LiberaCredFlag } from "@aula-agente/shared";

export interface RowForm {
  modelo: string;
  valor_base: string;
  entrada_pct: string;
  valor_entrada: string;
  parcelas: Record<string, string>;
}

interface Props {
  rows: RowForm[];
  prazos: string[];
  flags: LiberaCredFlag[];
  acknowledged: Set<string>;
  disabled: boolean;
  onChange: (rows: RowForm[]) => void;
  onAddPrazo: () => void;
}

const cell = "h-8 min-w-20 px-1.5 text-right text-sm";

export function LiberaCredGrid({ rows, prazos, flags, acknowledged, disabled, onChange, onAddPrazo }: Props) {
  const set = (i: number, patch: Partial<RowForm>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const status = (modelo: string) => {
    const fl = flags.filter((f) => f.modelo === modelo);
    if (fl.some((f) => f.level === "erro")) return { icon: "✕", cls: "text-destructive", label: "Erro" };
    if (fl.some((f) => !acknowledged.has(f.id))) return { icon: "⚠", cls: "text-amber-600", label: "Alerta" };
    return { icon: "✓", cls: "text-green-600", label: "Ok" };
  };
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="pr-2">Modelo</th><th className="pr-2">Base</th><th className="pr-2">Entrada %</th><th className="pr-2">Valor entrada</th>
              {prazos.map((p) => <th key={p} className="pr-2">{p}x</th>)}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const s = status(r.modelo);
              return (
                <tr key={i} className="border-t">
                  <td className="py-1 pr-2"><Input className="h-8 min-w-28 px-1.5 text-sm" aria-label="Modelo" value={r.modelo} disabled={disabled} onChange={(e) => set(i, { modelo: e.target.value })} /></td>
                  <td className="pr-2"><Input className={cell} aria-label="Valor base" inputMode="decimal" value={r.valor_base} disabled={disabled} onChange={(e) => set(i, { valor_base: e.target.value })} /></td>
                  <td className="pr-2"><Input className={cell} aria-label="Entrada %" inputMode="decimal" value={r.entrada_pct} disabled={disabled} onChange={(e) => set(i, { entrada_pct: e.target.value })} /></td>
                  <td className="pr-2"><Input className={cell} aria-label="Valor da entrada" inputMode="decimal" value={r.valor_entrada} disabled={disabled} onChange={(e) => set(i, { valor_entrada: e.target.value })} /></td>
                  {prazos.map((p) => (
                    <td key={p} className="pr-2"><Input className={cell} aria-label={`Parcela ${p}x`} inputMode="decimal" value={r.parcelas[p] ?? ""} disabled={disabled} onChange={(e) => set(i, { parcelas: { ...r.parcelas, [p]: e.target.value } })} /></td>
                  ))}
                  <td className="whitespace-nowrap pl-1">
                    <span className={s.cls} title={s.label} aria-label={s.label}>{s.icon}</span>
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange(rows.filter((_, k) => k !== i))} aria-label="Remover linha">×</Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onChange([...rows, { modelo: "", valor_base: "", entrada_pct: "", valor_entrada: "", parcelas: {} }])}>+ Linha</Button>
        <Button size="sm" variant="outline" disabled={disabled} onClick={onAddPrazo}>+ Prazo</Button>
      </div>
    </div>
  );
}
