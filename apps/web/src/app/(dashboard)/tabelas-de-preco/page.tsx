"use client";
import { useOrganization } from "@/providers/organization-provider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConsorcioTab } from "@/components/price-tables/consorcio-tab";
import { LiberaCredTab } from "@/components/price-tables/liberacred-tab";

// A restrição a gestor é feita pelo RouteGuard (MANAGER_ONLY_PREFIXES) e, de verdade, pela API.
export default function PriceTablesPage() {
  const { currentOrg, loading } = useOrganization();
  if (loading) return <p role="status">Carregando organização…</p>;
  if (!currentOrg) return <p>Selecione uma organização para abrir as tabelas de preço.</p>;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Tabelas de preço</h1>
      <Tabs defaultValue="consorcio">
        <TabsList>
          <TabsTrigger value="consorcio">Consórcio</TabsTrigger>
          <TabsTrigger value="liberacred">Libera Cred</TabsTrigger>
        </TabsList>
        <TabsContent value="consorcio"><ConsorcioTab key={currentOrg.id} organizationId={currentOrg.id} /></TabsContent>
        <TabsContent value="liberacred"><LiberaCredTab key={currentOrg.id} organizationId={currentOrg.id} /></TabsContent>
      </Tabs>
    </div>
  );
}
