"use client";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Sale = { id: string; closedAt: string; seller: string; operation: string; amount: number; origin: string; originEstimated: boolean };
type Data = { available: boolean; days: number; sales?: Sale[]; total?: { count: number; amount: number } };
const money = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function ClosedSalesCard({ organizationId }: { organizationId: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [days, setDays] = useState(30);
  const [sellerFilter, setSellerFilter] = useState("");
  const [businessFilter, setBusinessFilter] = useState("");
  const [originFilter, setOriginFilter] = useState("");
  useEffect(() => {
    let alive = true;
    apiFetch(`/organizations/${organizationId}/closed-sales?days=${days}`).then(result => { if (alive) setData(result as Data); }).catch(() => { if (alive) setData(null); });
    return () => { alive = false; };
  }, [organizationId, days]);
  if (!data) return null;
  const sales=data.sales??[];
  const filtered=sales.filter(sale=>(!sellerFilter||sale.seller===sellerFilter)&&(!businessFilter||sale.operation===businessFilter)&&(!originFilter||sale.origin===originFilter));
  const totalAmount=filtered.reduce((sum,sale)=>sum+sale.amount,0);
  const options=(key:"seller"|"operation"|"origin")=>[...new Set(sales.map(sale=>sale[key]))].sort();
  return <Card>
    <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2"><CardTitle>Vendas fechadas</CardTitle><select aria-label="Período das vendas" className="rounded-md border bg-background px-3 py-2 text-sm" value={days} onChange={event => setDays(Number(event.target.value))}><option value={30}>Últimos 30 dias</option><option value={90}>Últimos 90 dias</option><option value={365}>Últimos 12 meses</option></select></CardHeader>
    <CardContent>
      {!data.available ? <p className="text-sm text-muted-foreground">Não foi possível carregar as vendas neste momento.</p> : !sales.length ? <p className="text-sm text-muted-foreground">Nenhuma venda fechada nesse período.</p> : <>
        <div className="mb-3 grid gap-2 sm:grid-cols-3">{([['sellerFilter','Vendedor','seller'],['businessFilter','Tipo de negócio','operation'],['originFilter','Origem','origin']] as const).map(([state,label,key])=><label key={state} className="text-xs text-muted-foreground">{label}<select className="mt-1 block w-full rounded-md border bg-background px-2 py-2 text-sm text-foreground" value={state==='sellerFilter'?sellerFilter:state==='businessFilter'?businessFilter:originFilter} onChange={event=>state==='sellerFilter'?setSellerFilter(event.target.value):state==='businessFilter'?setBusinessFilter(event.target.value):setOriginFilter(event.target.value)}><option value="">Todos</option>{options(key).map(option=><option key={option} value={option}>{option.replaceAll('_',' ')}</option>)}</select></label>)}</div>
        <p className="mb-3 text-sm font-medium">{filtered.length} vendas · {money(totalAmount)}</p>
        <div className="overflow-x-auto"><table className="w-full min-w-[650px] text-left text-sm"><thead className="text-xs text-muted-foreground"><tr><th className="py-2 pr-3">Fechada em</th><th className="px-2">Vendedor</th><th className="px-2">Negócio</th><th className="px-2">Valor</th><th className="px-2">Origem</th></tr></thead><tbody>{filtered.map(sale => <tr key={`${sale.id}-${sale.closedAt}`} className="border-t"><td className="py-2 pr-3">{new Date(sale.closedAt).toLocaleDateString("pt-BR")}</td><td className="px-2">{sale.seller}</td><td className="px-2">{sale.operation.replaceAll("_", " ")}</td><td className="px-2">{sale.amount ? money(sale.amount) : "Valor ausente"}</td><td className="px-2">{sale.origin}{sale.originEstimated ? " · estimada" : ""}</td></tr>)}</tbody></table></div>
      </>}
    </CardContent>
  </Card>;
}
