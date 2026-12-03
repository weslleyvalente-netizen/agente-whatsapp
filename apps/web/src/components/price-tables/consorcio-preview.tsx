"use client";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { formatBRL, type ConsorcioQuote, type ConsorcioQuoteItem } from "@aula-agente/shared";
import { errMsg, formatCreditoCell, previewConsorcio, type RuleView } from "@/lib/price-tables";

const STATUS_TEXT: Record<string, string> = {
  sem_regra: "Sem regra para esse modelo.",
  bem_sem_vagas: "O bem da regra está sem vagas no site agora.",
  indisponivel: "Dados do site indisponíveis ou desatualizados.",
  requer_consultor:
    "Plano com parcela reduzida sem o crédito até a contemplação confirmado no site. A MarIAna não passa valores e encaminha ao consultor.",
};

// Na cota reduzida, valor_credito já é o crédito até a contemplação; credito_cheio vem à parte.
function Itens({ itens }: { itens: (ConsorcioQuoteItem & { credito_cheio?: number })[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-muted-foreground"><th className="pr-3">Prazo</th><th className="pr-3">Parcela</th><th className="pr-3">Crédito</th><th className="pr-3">Taxa adm.</th><th className="pr-3">Venda</th><th className="pr-3">Grupo</th><th>Vagas</th></tr></thead>
        <tbody>
          {itens.map((i) => (
            <tr key={`${i.grupo}-${i.prazo}-${i.parcela}`} className="border-t">
              <td className="pr-3">{i.prazo}x</td><td className="pr-3">{formatBRL(i.parcela)}</td><td className="pr-3">{formatCreditoCell(i)}</td>
              <td className="pr-3">{i.taxa_adm_pct}%</td><td className="pr-3">{i.tipo_venda}{i.reajuste ? ` · ${i.reajuste}` : ""}</td><td className="pr-3">{i.grupo}</td><td>{i.vagas}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type PreviewResult = ConsorcioQuote | { status: "ambiguo"; coleta: string; modelos_possiveis: string[] };

export function QuoteView({ quote }: { quote: PreviewResult }) {
  if (quote.status === "ambiguo") {
    return <p className="text-sm">Mais de um modelo possível: a MarIAna pergunta ao cliente qual destes antes de cotar — {quote.modelos_possiveis.join(", ")}.</p>;
  }
  if (quote.status !== "ok") return <p className="text-sm">{STATUS_TEXT[quote.status] ?? quote.status}</p>;
  return (
    <div className="space-y-3 text-sm">
      <p><strong>{quote.bem}</strong> · {quote.produto} · {quote.coleta}</p>
      <Itens itens={quote.itens} />
      {quote.menor_parcela && <p>Menor parcela: <strong>{formatBRL(quote.menor_parcela.parcela)}</strong> em {quote.menor_parcela.prazo}x</p>}
      {quote.parcela_reduzida_ate_contemplacao && (
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:bg-amber-950/30">
          <p className="font-medium">Cotas com parcela reduzida até a contemplação</p>
          <p>{quote.parcela_reduzida_ate_contemplacao.aviso}</p>
          <Itens itens={quote.parcela_reduzida_ate_contemplacao.itens} />
        </div>
      )}
      {quote.observacao && <p className="text-muted-foreground">Observação: {quote.observacao}</p>}
    </div>
  );
}

export function ConsorcioPreview({ organizationId, rules }: { organizationId: string; rules: RuleView[] }) {
  const active = rules.filter((r) => r.ativo);
  const [modelo, setModelo] = useState("");
  const [quote, setQuote] = useState<PreviewResult | null>(null);
  const [loading, setLoading] = useState(false);

  async function run() {
    if (!modelo) return;
    setLoading(true);
    try {
      setQuote(await previewConsorcio(organizationId, { modelo }));
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>Testar</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">Mostra o que a MarIAna recebe da ferramenta para um modelo.</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="preview-modelo">Modelo</Label>
            <select
              id="preview-modelo"
              className="h-9 min-w-56 rounded-md border bg-background px-2 text-sm"
              value={modelo}
              onChange={(e) => { setModelo(e.target.value); setQuote(null); }}
            >
              <option value="">Escolha um modelo…</option>
              {active.map((r) => <option key={r.id} value={r.label}>{r.label}</option>)}
            </select>
          </div>
          <Button onClick={run} disabled={!modelo || loading}>{loading ? "Consultando…" : "Testar"}</Button>
        </div>
        {quote && <QuoteView quote={quote} />}
      </CardContent>
    </Card>
  );
}
