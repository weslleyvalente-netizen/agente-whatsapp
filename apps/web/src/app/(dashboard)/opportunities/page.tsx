"use client";

import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { statusLabel } from "@/lib/opportunity-void";
import { useRouter, useSearchParams } from "next/navigation";
import { useOrganization } from "@/providers/organization-provider";
import { useRealtime } from "@/lib/realtime";
import { apiFetch } from "@/lib/api";
import { OPERATIONS, OPERATION_LABELS, FUNNEL_STAGE_LABELS, matchesOpportunitySearch, countSalesQueueGroups, SALES_QUEUE_ACT_NOW_GROUPS, SALES_QUEUE_LABELS, parseFunnelConversationParam, sortNewestSalesCards, trailingThrottle, reuseUnchanged } from "@aula-agente/shared";
import type { Operation, Task } from "@aula-agente/shared";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { OpportunityKanban, type OpportunityWithContact } from "@/components/opportunities/opportunity-kanban";
import { Input } from "@/components/ui/input";
import { OpportunityDetailDialog } from "@/components/opportunities/opportunity-detail-dialog";
import { ChatPanel } from "@/components/inbox/chat-panel";
import { Dialog,DialogContent,DialogHeader,DialogTitle } from "@/components/ui/dialog";
import { TaskDetailPanel } from "@/components/tasks/task-detail-panel";
import { ExceptionsPanel } from "@/components/lead-distribution/exceptions-panel";
import { OpportunityForm } from "@/components/opportunities/opportunity-form";

import { AttendanceSalesBoardView, type AttendanceBoardRow } from '@/components/opportunities/sales-attendance-board';

import { nextAttendance } from '@/lib/attendance-workflow';

type AttendanceViewRow = OpportunityWithContact & AttendanceBoardRow;
export default function OpportunitiesPage() {
  const { currentOrg } = useOrganization();
  const router = useRouter();
  const conversaParam = parseFunnelConversationParam(useSearchParams().get("conversa"));
  const [orphanTasks,setOrphanTasks]=useState<Array<Task & {queue_group:string;wa_contacts:{name:string|null;phone:string}|null}>>([]);
  const [orphanSelected,setOrphanSelected]=useState<(typeof orphanTasks)[number]|null>(null);
  const [unidentified,setUnidentified]=useState<{id:string;contact_id:string;last_message_at:string;wa_contacts:{name:string|null;phone:string}|null}[]>([]);
  const [unidentifiedSelected,setUnidentifiedSelected]=useState<string|null>(null);
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  const [searchSelected, setSearchSelected] = useState<OpportunityWithContact | null>(null);
  const [attendanceSelected,setAttendanceSelected]=useState(false);
  const [attendanceNotice,setAttendanceNotice]=useState<string|null>(null);
  const [queueView,setQueueView]=useState(true);
  const [attendanceRows,setAttendanceRows]=useState<AttendanceViewRow[]>([]);
  const [attendanceError,setAttendanceError]=useState<string|null>(null);
  const attendanceEnabled=currentOrg?.settings.sales_attendance_pilot_enabled===true;
  const attendanceScope=useRef(currentOrg?.id);
  attendanceScope.current=currentOrg?.id;
  useEffect(()=>{setAttendanceRows([]);setAttendanceError(null);setSearchSelected(null);setAttendanceSelected(false);setAttendanceNotice(null)},[currentOrg?.id]);
  const [freezeFilter,setFreezeFilter]=useState("active");
  const [contactFilter,setContactFilter]=useState("all");
  const [status, setStatus] = useState("open");
  const attendancePilotActive=attendanceEnabled && queueView && status==='open' && !searching;
  const [operation, setOperation] = useState<Operation>("vehicle_sale");
  const [opportunities, setOpportunities] = useState<OpportunityWithContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Fetched once across all funnels (not per-tab) so every tab's badge count
  // is known without refetching on every switch; the Kanban below filters
  // this same list down to the selected operation.
  const fetchOpportunities = useCallback(async (showLoading = false) => {
    if (!currentOrg) return;
    if (showLoading) setLoading(true);
    if (showLoading) setError(null);
    setRefreshError(null);
    try {
      // The three lists are independent: fetch them in parallel and show each as soon as it arrives.
      const jobs: Promise<unknown>[] = [apiFetch(`/organizations/${currentOrg.id}/opportunities${searching ? "" : `?status=${status}`}`).then((next: OpportunityWithContact[]) => setOpportunities(prev => reuseUnchanged(prev, next)))];
      if (currentOrg.settings.sales_action_queue_enabled === true) jobs.push(apiFetch(`/organizations/${currentOrg.id}/opportunities/pending-tasks`).then(setOrphanTasks)); else setOrphanTasks([]);
      if (currentOrg.settings.sales_auto_pipeline_enabled === true) jobs.push(apiFetch(`/organizations/${currentOrg.id}/opportunities/unidentified`).then(setUnidentified)); else setUnidentified([]);
      if(currentOrg.settings.sales_attendance_pilot_enabled===true) jobs.push(apiFetch(`/organizations/${currentOrg.id}/sales-attendance`).then(result=>{if(attendanceScope.current===currentOrg.id){setAttendanceRows(result.rows??[]);setAttendanceError(null)}}).catch(err=>{if(attendanceScope.current===currentOrg.id)setAttendanceError((err as Error).message)})); else {setAttendanceRows([]);setAttendanceError(null)}
      await Promise.all(jobs);
    } catch (err) {
      if (showLoading) setError((err as Error).message);
      else setRefreshError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [currentOrg, status, searching]);

  const countsByOperation = useMemo(() => {
    const counts = new Map<Operation, number>();
    for (const o of opportunities) {
      counts.set(o.operation, (counts.get(o.operation) ?? 0) + 1);
    }
    return counts;
  }, [opportunities]);

  const opportunitiesForTab = useMemo(
    () => opportunities.filter((o) => (currentOrg?.settings.sales_action_queue_enabled === true && queueView || o.operation === operation) && (contactFilter==="all" || !o.contact_state?.contactedSinceAssigned) && (freezeFilter==="all" || (freezeFilter==="frozen" ? !!o.frozen_until && o.frozen_until>new Date().toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"}) : !o.frozen_until || o.frozen_until<=new Date().toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"})))),
    [opportunities, operation, freezeFilter, contactFilter, currentOrg, queueView,attendanceEnabled,status]
  );

  const orphanTasksForSearch=useMemo(()=>orphanTasks.filter(t=>matchesOpportunitySearch({wa_contacts:t.wa_contacts,commercial_notes:t.description,next_action:t.title},query)),[orphanTasks,query]);
  const orphanActionable=orphanTasksForSearch.filter(t=>t.queue_group!=="no_response").length;
  const queueActive=!attendancePilotActive && currentOrg?.settings.sales_action_queue_enabled===true && queueView && status==="open" && !searching;
  // Contador "Para agir agora": mesma lista e mesma classificação do Kanban, sem consulta nova.
  const actNowCounts=useMemo(()=>queueActive?countSalesQueueGroups(opportunitiesForTab.map(o=>({...o,tasks:o.sales_state?.tasks})),new Date().toISOString()):null,[queueActive,opportunitiesForTab]);
  const actNowTotal=actNowCounts?SALES_QUEUE_ACT_NOW_GROUPS.reduce((n,g)=>n+actNowCounts[g],0)+orphanActionable:0;
  const [orphanOpen,setOrphanOpen]=useState(false);
  // Abre sozinho quando surge pendência que exige ação (uma vez); depois respeita o que o vendedor fizer.
  const orphanAutoOpened=useRef(false);
  useEffect(()=>{if(orphanActionable>0&&!orphanAutoOpened.current){orphanAutoOpened.current=true;setOrphanOpen(true)}},[orphanActionable]);
  const scrollToId=(id:string)=>document.getElementById(id)?.scrollIntoView({behavior:"smooth",block:"start"});
  const searchResults = useMemo(() => sortNewestSalesCards(opportunities.filter(o => matchesOpportunitySearch(o, query))), [opportunities, query]);

  useEffect(() => {
    fetchOpportunities(true);
  }, [fetchOpportunities]);

  // Deep link /opportunities?conversa=<id> (pushes, ícone, links do Início e das tarefas): abre o card do cliente no funil.
  // Resolve uma vez por valor do parâmetro, depois que a lista carregou; qualquer falha deixa o funil normal na tela.
  const listsRef = useRef({ opportunities, unidentified });
  useEffect(() => { listsRef.current = { opportunities, unidentified }; }, [opportunities, unidentified]);
  const resolvedParamRef = useRef<string | null>(null);
  const clearConversaParam = useCallback(() => { if (conversaParam) router.replace("/opportunities"); }, [conversaParam, router]);
  const orgId = currentOrg?.id;
  useEffect(() => {
    if (!conversaParam) { resolvedParamRef.current = null; return; }
    if (!orgId || loading || resolvedParamRef.current === conversaParam) return;
    resolvedParamRef.current = conversaParam;
    (async () => {
      try {
        const { opportunity_id } = await apiFetch(`/organizations/${orgId}/conversations/${conversaParam}/funnel-target`) as { opportunity_id: string | null };
        const { opportunities: list, unidentified: pending } = listsRef.current;
        const found = opportunity_id ? list.find(o => o.id === opportunity_id) : undefined;
        if (found) setSearchSelected(found);
        else if (!opportunity_id && pending.some(row => row.id === conversaParam)) setUnidentifiedSelected(conversaParam);
        else router.replace(`/inbox?id=${conversaParam}`);
      } catch {
        router.replace("/opportunities");
      }
    })();
  }, [conversaParam, orgId, loading, router]);

  // Background refreshes (timer and realtime) are throttled and skipped while the tab is hidden:
  // every conversation update used to trigger three full scans of the organization.
  const fetchRef = useRef(fetchOpportunities);
  useEffect(() => { fetchRef.current = fetchOpportunities; }, [fetchOpportunities]);
  const refreshQuietly = useMemo(() => trailingThrottle(() => { if (!document.hidden) fetchRef.current(); }, 15000), []);
  useEffect(() => () => refreshQuietly.cancel(), [refreshQuietly]);

  useEffect(() => {
    if (!currentOrg?.settings.sales_workspace_enabled && !currentOrg?.settings.sales_action_queue_enabled && !attendanceEnabled) return;
    const timer = setInterval(refreshQuietly, 30000);
    return () => clearInterval(timer);
  }, [currentOrg, refreshQuietly, attendanceEnabled]);
  useRealtime({ table: "conversations", filter: currentOrg ? `organization_id=eq.${currentOrg.id}` : undefined, onUpdate: refreshQuietly, enabled: currentOrg?.settings.sales_workspace_enabled === true || currentOrg?.settings.sales_action_queue_enabled === true || attendanceEnabled });

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between max-md:flex-wrap max-md:gap-2">
        <div><h1 className="text-2xl font-semibold tracking-tight">Funil de vendas</h1><p className="mt-1 text-sm text-muted-foreground">Clientes, conversas e próximas ações em um só lugar.</p></div>
        <OpportunityForm key={operation} operation={operation} onSaved={fetchOpportunities} />
      </div>
      {orphanSelected && currentOrg && <TaskDetailPanel task={{...orphanSelected,conversations:null}} taskId={orphanSelected.id} organizationId={currentOrg.id} onClose={()=>setOrphanSelected(null)} onTaskChanged={()=>fetchOpportunities()} onTaskClosed={id=>setOrphanTasks(prev=>prev.filter(t=>t.id!==id))}/>}
      {unidentifiedSelected&&<Dialog open onOpenChange={open=>{if(!open){setUnidentifiedSelected(null);clearConversaParam()}}}><DialogContent className="sm:max-w-4xl"><DialogHeader><DialogTitle>Atendimento — operação a identificar</DialogTitle></DialogHeader><div className="h-[65vh] max-md:h-[70dvh]"><ChatPanel compact key={unidentifiedSelected} conversationId={unidentifiedSelected} onClose={()=>{setUnidentifiedSelected(null);clearConversaParam()}} onConversationChanged={()=>fetchOpportunities()}/></div></DialogContent></Dialog>}
      <ExceptionsPanel />
      {actNowCounts && !loading && !error && <section aria-label="Para agir agora" className="flex flex-wrap items-center gap-2 rounded-2xl border bg-card px-3 py-2"><strong className="text-sm">Para agir agora: {actNowTotal}</strong>{SALES_QUEUE_ACT_NOW_GROUPS.map(g=><Button key={g} size="sm" variant="outline" className="max-md:h-11" disabled={!actNowCounts[g]} onClick={()=>{window.dispatchEvent(new CustomEvent("fila-abrir",{detail:g}));setTimeout(()=>scrollToId(`fila-${g}`),0)}}>{SALES_QUEUE_LABELS[g]}<Badge variant={actNowCounts[g]?"default":"secondary"}>{actNowCounts[g]}</Badge></Button>)}{orphanActionable>0&&<Button size="sm" variant="outline" className="max-md:h-11" onClick={()=>{setOrphanOpen(true);setTimeout(()=>scrollToId("pendencias-sem-negocio"),0)}}>Pendências sem negócio<Badge>{orphanActionable}</Badge></Button>}</section>}
      <section aria-label="Busca e filtros do funil" className="space-y-3 rounded-2xl border bg-card p-3 md:p-4">
      <div className="flex flex-wrap items-center gap-2"><Input className="min-w-48 flex-1 rounded-full max-md:h-11" aria-label="Buscar no funil" placeholder="Buscar nome, telefone, modelo, observações..." value={query} onChange={e => setQuery(e.target.value)} />{searching && <Button variant="outline" className="max-md:h-11" onClick={() => setQuery("")}>Limpar busca</Button>}</div>
      {searching && <p className="text-sm text-muted-foreground">Busca em todos os funis e situações, incluindo ganhos e perdidos.</p>}
      {(currentOrg?.settings.sales_action_queue_enabled===true || attendanceEnabled) && !searching && status==="open" && <div className="flex flex-wrap gap-2"><Button className="max-md:h-11 max-md:w-full" variant={queueView?"default":"outline"} onClick={()=>setQueueView(true)}>Fila de atendimento · todos os funis</Button><Button className="max-md:h-11 max-md:w-full" variant={!queueView?"default":"outline"} onClick={()=>setQueueView(false)}>Etapas comerciais</Button></div>}
      {!searching && !attendancePilotActive && <><label className="flex items-center gap-2 text-sm max-md:w-full">Fila<select value={freezeFilter} onChange={e=>setFreezeFilter(e.target.value)} className="rounded border bg-background p-2 max-md:h-11 max-md:flex-1"><option value="active">Para agir</option><option value="frozen">Congelados</option><option value="all">Todos</option></select></label><label className="flex items-center gap-2 text-sm max-md:w-full">Contato<select aria-label="Filtro de contato" value={contactFilter} onChange={e=>setContactFilter(e.target.value)} className="rounded border bg-background p-2 max-md:h-11 max-md:flex-1"><option value="all">Todos</option><option value="none">Sem contato</option></select></label><div className="flex w-fit flex-wrap gap-1 rounded-full bg-muted p-1 max-md:w-full" aria-label="Situação do negócio">{[{value:"open",label:"Em andamento"},{value:"won",label:"Ganhos"},{value:"lost",label:"Perdidos"}].map(item => <Button key={item.value} className="rounded-full max-md:h-11 max-md:flex-1" variant={status===item.value ? "outline" : "ghost"} aria-pressed={status===item.value} onClick={()=>setStatus(item.value)}>{item.label}</Button>)}</div>
      {!(currentOrg?.settings.sales_action_queue_enabled===true && queueView && status==="open") && <Tabs value={operation} onValueChange={(v) => setOperation(v as Operation)}>
        <TabsList className="h-auto flex-wrap">
          {OPERATIONS.map((op) => (
            <TabsTrigger key={op} value={op} className="gap-1.5 max-md:min-h-11">
              {OPERATION_LABELS[op]}
              <Badge variant={op === operation ? "default" : "secondary"}>{countsByOperation.get(op) ?? 0}</Badge>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>}</>}
      </section>
      {refreshError && <p role="alert" className="text-sm text-destructive">A atualização falhou. O atendimento aberto foi preservado: {refreshError}</p>}
      {loading && <p className="text-sm text-muted-foreground">Carregando oportunidades...</p>}
      {!loading && error && (
        <div className="space-y-2 rounded border border-destructive/30 bg-destructive/10 p-4 text-sm">
          <p className="text-destructive">Não foi possível carregar as oportunidades: {error}</p>
          <Button variant="outline" size="sm" onClick={() => fetchOpportunities(true)}>
            Tentar novamente
          </Button>
        </div>
      )}
      {!loading && !error && searching && <section className="space-y-3" aria-label="Resultados da busca"><p className="text-sm text-muted-foreground">{searchResults.length} negócio(s) encontrado(s)</p>{searchResults.map(o => <button key={o.id} type="button" className="block w-full rounded-lg border p-4 text-left hover:bg-muted/50" onClick={() => setSearchSelected(o)}><strong>{o.wa_contacts?.name || "Sem nome"}</strong><p className="text-sm text-muted-foreground">{o.wa_contacts?.phone} · {OPERATION_LABELS[o.operation]} · {statusLabel(o.status)} · {FUNNEL_STAGE_LABELS[o.stage] ?? o.stage}</p><p className="mt-1 text-sm">{o.product_model ?? o.product ?? o.next_action ?? "Abrir detalhes"}</p></button>)}{!searchResults.length && <p>Nenhum negócio encontrado. Confira também se o contato já possui uma oportunidade registrada.</p>}</section>}
      {attendanceNotice&&<p role="status" className="rounded-lg border p-3 text-sm">{attendanceNotice}</p>}
      {searchSelected && <OpportunityDetailDialog key={searchSelected.id} startInConversation={attendanceSelected} onNextAttendance={attendanceSelected?async()=>{
        const orgId=currentOrg?.id;if(!orgId)return;
        const result=await apiFetch(`/organizations/${orgId}/sales-attendance`);
        if(attendanceScope.current!==orgId)return;
        const rows:AttendanceViewRow[]=result.rows??[];setAttendanceRows(rows);
        const next=nextAttendance(rows,searchSelected.contact_id,new Date().toISOString());
        setSearchSelected(next);clearConversaParam();
        if(!next){setAttendanceSelected(false);setAttendanceNotice('Nenhum outro atendimento pendente na sua fila agora. Retornos futuros continuam programados.');}
      }:undefined} opportunity={attendanceRows.find(o=>o.id===searchSelected.id) ?? opportunities.find(o => o.id === searchSelected.id) ?? searchSelected} onClose={() => { setSearchSelected(null); setAttendanceSelected(false); clearConversaParam(); }} onChanged={fetchOpportunities}/>}
      {!loading && !error && !searching && attendancePilotActive && <>{attendanceError && <p role="alert" className="text-sm text-destructive">Não foi possível atualizar a fila de atendimento: {attendanceError} <Button size="sm" variant="outline" onClick={()=>fetchOpportunities()}>Tentar novamente</Button></p>}<AttendanceSalesBoardView rows={attendanceRows} now={new Date().toISOString()} onOpen={row=>{setAttendanceSelected(true);setAttendanceNotice(null);setSearchSelected(row)}}/></>}
      {!loading && !error && !searching && !attendancePilotActive && (
        <OpportunityKanban queueMode={currentOrg?.settings.sales_action_queue_enabled===true && queueView && status==="open"} workspaceEnabled={(currentOrg?.settings.sales_workspace_enabled === true || currentOrg?.settings.sales_action_queue_enabled === true || attendanceEnabled) && status === "open"} operation={operation} opportunities={opportunitiesForTab} onChanged={fetchOpportunities} />
      )}
      {!attendancePilotActive && <section aria-label="Outros atendimentos" className="space-y-3">
      {currentOrg?.settings.sales_action_queue_enabled===true && <details id="pendencias-sem-negocio" open={orphanOpen} onToggle={e=>setOrphanOpen(e.currentTarget.open)} className="scroll-mt-4 rounded-xl border bg-muted/20 p-4"><summary className="cursor-pointer font-medium">Pendências antigas sem negócio aberto ({orphanActionable})</summary><p className="mt-2 text-sm text-muted-foreground">Tarefas preservadas. Revise aqui para vincular ao negócio correto; nenhuma foi excluída ou marcada como perdida.</p><div className="mt-3 flex flex-wrap gap-2">{orphanTasksForSearch.filter(t=>t.queue_group!=="no_response").map(t=><Button key={t.id} variant="outline" onClick={()=>setOrphanSelected(t)}>{t.wa_contacts?.name||t.wa_contacts?.phone} · {t.due_date}{t.type==="customer_unresponsive"?" · Sem resposta":""}</Button>)}</div></details>}
      {currentOrg?.settings.sales_action_queue_enabled===true && <details className="rounded-xl border bg-muted/20 p-4"><summary className="cursor-pointer text-muted-foreground">Sem resposta · tarefas antigas ({orphanTasksForSearch.filter(t=>t.queue_group==="no_response").length})</summary><p className="mt-2 text-sm text-muted-foreground">Fora da fila principal. Mantidas para revisão, sem envio ou encerramento automático.</p><div className="mt-3 flex flex-wrap gap-2">{orphanTasksForSearch.filter(t=>t.queue_group==="no_response").map(t=><Button key={t.id} variant="outline" onClick={()=>setOrphanSelected(t)}>{t.wa_contacts?.name||t.wa_contacts?.phone} · {t.due_date}</Button>)}</div></details>}
      {currentOrg?.settings.sales_auto_pipeline_enabled===true && <details className="rounded-xl border bg-muted/20 p-4"><summary className="cursor-pointer font-medium">A identificar ({unidentified.length})</summary><p className="text-sm text-muted-foreground">Contatos em atendimento sem negócio. A operação precisa ser identificada antes de criar o card.</p><div className="mt-3 flex flex-wrap gap-2">{unidentified.filter(row=>!searching || `${row.wa_contacts?.name??""} ${row.wa_contacts?.phone??""}`.toLowerCase().includes(query.toLowerCase())).map(row=><Button variant="outline" key={row.id} onClick={()=>setUnidentifiedSelected(row.id)}>{row.wa_contacts?.name||row.wa_contacts?.phone||"Contato"}</Button>)}</div></details>}
      </section>}
    </div>
  );
}
