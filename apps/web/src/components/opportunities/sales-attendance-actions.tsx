"use client";
import { useRef, useState } from 'react';
import { FUNNEL_STAGE_LABELS, OPERATION_LABELS, attendanceActionsFor, primaryAttendanceAction, ATTENDANCE_ACTIONS, resolveBusinessCalendar, suggestAttendanceReturn, type AttendanceSalesAction, type Opportunity, type Operation } from '@aula-agente/shared';
import { useOrganization } from '@/providers/organization-provider';
import { apiFetch } from '@/lib/api';
import { formatAttendanceReturnLocal, parseAttendanceReturnLocal } from '@/lib/attendance-return-time';
import { Button } from '@/components/ui/button';

export function AttendanceActionBarView({ operation='contemplated_letter', stage, busy, onAction, onCloseDeal }: { operation?: Operation; stage: string; busy: boolean; onAction: (action: AttendanceSalesAction) => void; onCloseDeal: (outcome: 'won'|'lost') => void }) {
 const primary = primaryAttendanceAction(operation,stage);
 const actions=attendanceActionsFor(operation);
 const label=(id:string)=>actions.find(a=>a.id===id)?.label??ATTENDANCE_ACTIONS[id]?.label;
 return <section aria-label="Ações comerciais" className="border-b bg-background px-3 py-2">
  <p className="mb-2 text-xs text-muted-foreground">{OPERATION_LABELS[operation]} · <strong className="text-foreground">{FUNNEL_STAGE_LABELS[stage] ?? stage}</strong></p>
  <div className="flex flex-wrap items-center gap-2">
   <Button className="min-h-10" disabled={busy} onClick={()=>primary==='won'?onCloseDeal('won'):onAction(primary)}>{primary==='won'?'Registrar venda':label(primary)}</Button>
   {primary!=='schedule' && <Button variant="outline" className="min-h-10" disabled={busy} onClick={()=>onAction('schedule')}>Agendar retorno</Button>}
   <details className="relative"><summary className="cursor-pointer rounded px-2 py-2 text-xs">Mais ações</summary><div className="absolute bottom-full right-0 z-30 mb-2 grid w-60 gap-1 rounded-lg border bg-background p-2 shadow-lg">
    {actions.map(a=>a.id).filter(a=>a!==primary&&a!=='schedule').map(a=><Button key={a} variant="ghost" className="justify-start" disabled={busy} onClick={e=>{e.currentTarget.closest('details')?.removeAttribute('open');onAction(a)}}>{label(a)}</Button>)}
    {primary!=='won'&&<Button variant="ghost" disabled={busy} onClick={()=>onCloseDeal('won')}>Registrar venda</Button>}<Button variant="ghost" disabled={busy} onClick={()=>onCloseDeal('lost')}>Encerrar negociação</Button>
   </div></details>
  </div>
 </section>;
}
export function AttendanceSalesActions({ opportunity, onChanged, onCloseDeal }: { opportunity: Opportunity; onChanged: () => void; onCloseDeal: (outcome:'won'|'lost')=>void }) {
 const { currentOrg } = useOrganization();
 const [action,setAction] = useState<AttendanceSalesAction|null>(null);
 const [date,setDate] = useState(''); const [busy,setBusy] = useState(false); const [error,setError] = useState<string|null>(null);
 const [saved,setSaved] = useState<string|null>(null);
 const pending = useRef<{ signature:string; id:string }|null>(null);
 const calendar = resolveBusinessCalendar(currentOrg?.settings.business_calendar);
 function choose(next:AttendanceSalesAction) {
  try { setDate(formatAttendanceReturnLocal(suggestAttendanceReturn(new Date(),calendar),calendar.timeZone)); setAction(next); setError(null); setSaved(null); pending.current=null; }
  catch(err){ setError((err as Error).message); }
 }
 async function save() {
  if(!action||busy)return;
  const returnAt=parseAttendanceReturnLocal(date,calendar.timeZone);
  if(!returnAt){setError('Informe uma data e horário válidos');return;}
  const signature=`${opportunity.id}:${action}:${returnAt}`;
  if(pending.current?.signature!==signature)pending.current={signature,id:crypto.randomUUID()};
  setBusy(true);setError(null);
  try {
   await apiFetch(`/opportunities/${opportunity.id}/sales-attendance-action`,{method:'POST',body:JSON.stringify({request_id:pending.current.id,action,return_at:returnAt})});
   setSaved('Ação registrada e retorno programado.');setAction(null);pending.current=null;onChanged();
  } catch(err){setError((err as Error).message);} finally {setBusy(false);}
 }
 return <div className="shrink-0">
  <AttendanceActionBarView operation={opportunity.operation} stage={opportunity.stage} busy={busy} onAction={choose} onCloseDeal={onCloseDeal}/>
  {action && <div className="max-h-56 space-y-2 overflow-y-auto border-b bg-muted/30 px-3 py-2">
   <p className="text-sm font-medium">{attendanceActionsFor(opportunity.operation).find(a=>a.id===action)?.label}</p>
   <p className="text-xs text-muted-foreground">{action==='analysis_transfer'?'Registre quando o cliente escolheu uma carta e o processo começou. Isso não conclui a venda.':action==='proposal_sent'?'Registra que você apresentou as opções, inclusive pelo celular. Este botão não envia mensagem.':'Registre o próximo passo e quando conferir novamente.'}</p>
   <label className="block text-xs">Próximo acompanhamento · {calendar.timeZone}<input aria-label="Data e horário do retorno" type="datetime-local" className="mt-1 block w-full rounded border bg-background p-2 text-sm" value={date} disabled={busy} onChange={e=>setDate(e.target.value)}/></label>
   {opportunity.frozen_until && <p className="text-xs text-amber-700">Há um retorno congelado até {opportunity.frozen_until}. Para antecipar a retomada, use Reagendar / descongelar no negócio.</p>}
   <div className="flex gap-2"><Button size="sm" disabled={busy} onClick={save}>{busy?'Registrando…':'Confirmar e programar retorno'}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={()=>setAction(null)}>Cancelar</Button></div>
  </div>}
  {error&&<p role="alert" className="px-3 py-2 text-xs text-destructive">{error}</p>}
  {saved&&<p role="status" className="px-3 py-1 text-xs text-emerald-700">{saved}</p>}
 </div>;
}
