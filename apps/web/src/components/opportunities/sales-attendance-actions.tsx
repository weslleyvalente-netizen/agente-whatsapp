"use client";
import { useEffect, useRef, useState } from 'react';
import { FUNNEL_STAGE_LABELS, OPERATION_LABELS, attendanceActionsFor, primaryAttendanceAction, ATTENDANCE_ACTIONS, resolveBusinessCalendar, suggestAttendanceReturn, type AttendanceSalesAction, type Opportunity, type Operation } from '@aula-agente/shared';
import { useOrganization } from '@/providers/organization-provider';
import { apiFetch } from '@/lib/api';
import { formatAttendanceReturnLocal, parseAttendanceReturnLocal } from '@/lib/attendance-return-time';
import { Button } from '@/components/ui/button';
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription } from '@/components/ui/dialog';

import { suggestedAttendanceActions, registerThenContinue } from '@/lib/attendance-workflow';

const WAIT_LABELS:Record<string,string>={waiting_customer:'Aguardando cliente',waiting_bank:'Aguardando banco',continue_later:'Continuar depois'};
type ChoicesProps={operation:Operation;stage?:string;busy:boolean;onAction:(action:string)=>void;onCloseDeal:(outcome:'won'|'lost')=>void};
export function AttendanceOutcomeChoicesView({operation,stage='interest_received',busy,onAction,onCloseDeal}:ChoicesProps){
 const [showAll,setShowAll]=useState(false);
 const suggested=suggestedAttendanceActions(operation,stage);
 const actions=attendanceActionsFor(operation).filter(a=>a.id!=='schedule');
 return <div className="min-w-0 space-y-4">
  {!showAll?<><p className="text-sm font-medium">O que aconteceu?</p><div className="grid gap-2">{suggested.map(id=><Button key={id} variant="outline" className="h-auto min-h-12 justify-start whitespace-normal text-left" disabled={busy} onClick={()=>id==='won'?onCloseDeal('won'):onAction(id)}>{id==='won'?'Venda concluída':WAIT_LABELS[id]??actions.find(a=>a.id===id)?.label}</Button>)}</div><Button variant="ghost" className="min-h-11 w-full" onClick={()=>setShowAll(true)}>Outros resultados</Button></>:<>
  <div><p className="mb-2 text-sm font-medium">O que aconteceu?</p><div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">{actions.map(a=><Button key={a.id} variant="outline" className="h-auto min-h-12 w-full justify-start whitespace-normal break-words px-3 py-3 text-left" disabled={busy} onClick={()=>onAction(a.id)}>{a.label}</Button>)}</div></div>
  <div><p className="mb-2 text-sm font-medium">A etapa continua a mesma</p><div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">{Object.entries(WAIT_LABELS).filter(([key])=>key!=='waiting_bank'||['financing','contemplated_letter'].includes(operation)).map(([key,label])=><Button key={key} variant="outline" className="h-auto min-h-12 w-full justify-start whitespace-normal px-3 py-3 text-left" disabled={busy} onClick={()=>onAction(key)}>{label}</Button>)}</div></div>
  <div className="grid grid-cols-1 gap-2 border-t pt-3 sm:grid-cols-2"><Button className="min-h-12 whitespace-normal" disabled={busy} onClick={()=>onCloseDeal('won')}>Venda concluída</Button><Button variant="outline" className="min-h-12 whitespace-normal" disabled={busy} onClick={()=>onCloseDeal('lost')}>Não vai seguir</Button></div>
 </>}
 </div>;
}
export function AttendanceActionBarView({ operation='contemplated_letter', stage, busy, onAction, onCloseDeal,onComplete }: { operation?: Operation; stage: string; busy: boolean; onAction: (action: AttendanceSalesAction) => void; onCloseDeal: (outcome: 'won'|'lost') => void;onComplete?:()=>void }) {
 const primary=primaryAttendanceAction(operation,stage),actions=attendanceActionsFor(operation);
 return <section aria-label="Ações comerciais" className="min-w-0 border-b bg-background px-3 py-2">
  <Button variant="outline" className="min-h-11 w-full md:hidden" disabled={busy} onClick={onComplete}>Registrar atendimento</Button>
  <p className="hidden">{OPERATION_LABELS[operation]} · <strong className="text-foreground">{FUNNEL_STAGE_LABELS[stage]??stage}</strong></p>
  <div className="hidden min-w-0 grid-cols-2 gap-2 md:grid">
   <Button className="h-auto min-h-11 w-full whitespace-normal px-3 py-2" disabled={busy} onClick={()=>primary==='won'?onCloseDeal('won'):onAction(primary)}>{primary==='won'?'Registrar venda':actions.find(a=>a.id===primary)?.label??ATTENDANCE_ACTIONS[primary]?.label}</Button>
   <Button variant="outline" className="h-auto min-h-11 w-full whitespace-normal px-3 py-2" disabled={busy} onClick={onComplete}>Registrar atendimento</Button>
  </div>
  {primary!=='schedule'&&<Button variant="ghost" className="mt-1 hidden min-h-10 w-full whitespace-normal" disabled={busy} onClick={()=>onAction('continue_later')}>Agendar retorno</Button>}
 </section>;
}
export function AttendanceSalesActions({ opportunity, onChanged, onCloseDeal, requestedAction, onRequestHandled, onNextAttendance, onBusyChange }: { opportunity: Opportunity; onChanged: () => void; onCloseDeal: (outcome:'won'|'lost')=>void;requestedAction?:string|null;onRequestHandled?:()=>void;onNextAttendance?:()=>Promise<void>;onBusyChange?:(busy:boolean)=>void }) {
 const {currentOrg}=useOrganization();
 const [open,setOpen]=useState(false),[action,setAction]=useState<string|null>(null),[date,setDate]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[saved,setSaved]=useState<string|null>(null);
 const pending=useRef<{signature:string;id:string}|null>(null);
 const calendar=resolveBusinessCalendar(currentOrg?.settings.business_calendar);
 const actionLabel=action?WAIT_LABELS[action]??attendanceActionsFor(opportunity.operation).find(a=>a.id===action)?.label:null;
 function choose(next:string){
  try{setDate(formatAttendanceReturnLocal(suggestAttendanceReturn(new Date(),calendar),calendar.timeZone));setAction(next==='schedule'?'continue_later':next);setOpen(true);setError(null);setSaved(null);pending.current=null;}
  catch(err){setError((err as Error).message);}
 }
 useEffect(()=>{if(!requestedAction)return;if(requestedAction==='choose'){setAction(null);setError(null);setOpen(true)}else choose(requestedAction);onRequestHandled?.();},[requestedAction]);
 function closeDeal(outcome:'won'|'lost'){setOpen(false);setAction(null);onCloseDeal(outcome);}
 async function save(advance=false){
  if(!action||busy)return;
  const returnAt=parseAttendanceReturnLocal(date,calendar.timeZone);
  if(!returnAt){setError('Informe a data e o horário do próximo retorno');return;}
  const signature=`${opportunity.id}:${action}:${returnAt}`;
  if(pending.current?.signature!==signature)pending.current={signature,id:crypto.randomUUID()};
  const requestId=pending.current.id;
  setBusy(true);onBusyChange?.(true);setError(null);
  try{await registerThenContinue(()=>apiFetch(`/opportunities/${opportunity.id}/sales-attendance-completion`,{method:'POST',body:JSON.stringify({request_id:requestId,result:action,return_at:returnAt})}));setSaved('Resultado registrado e próximo retorno programado.');setAction(null);setOpen(false);pending.current=null;onChanged();if(advance){try{await onNextAttendance?.();}catch{setSaved('Atendimento registrado. Não foi possível abrir o próximo; volte à fila para continuar.');}}}
  catch(err){setError((err as Error).message);}finally{setBusy(false);onBusyChange?.(false);}
 }
 return <div className="min-w-0 shrink-0">
  <AttendanceActionBarView operation={opportunity.operation} stage={opportunity.stage} busy={busy} onAction={choose} onCloseDeal={closeDeal} onComplete={()=>{setAction(null);setError(null);setOpen(true)}}/>
  <Dialog open={open} onOpenChange={value=>{if(!busy)setOpen(value)}}>
   <DialogContent className="max-h-[85dvh] min-w-0 overflow-y-auto sm:max-w-lg" showCloseButton={!busy}>
    <DialogHeader className="pr-10"><DialogTitle>Registrar atendimento</DialogTitle><DialogDescription>{OPERATION_LABELS[opportunity.operation]} · {FUNNEL_STAGE_LABELS[opportunity.stage]??opportunity.stage}</DialogDescription></DialogHeader>
    {!action?<AttendanceOutcomeChoicesView operation={opportunity.operation} stage={opportunity.stage} busy={busy} onAction={choose} onCloseDeal={closeDeal}/>:<div className="min-w-0 space-y-4">
     <p className="text-base font-semibold">{actionLabel}</p>
     <p className="text-sm text-muted-foreground">{WAIT_LABELS[action]?'A etapa comercial será mantida. Defina quando revisar este atendimento.':'O resultado e o retorno serão registrados juntos. Este botão não envia mensagem ao cliente.'}</p>
     <label className="block min-w-0 text-sm font-medium">Próximo retorno obrigatório<input aria-label="Data e horário do retorno" required type="datetime-local" className="mt-2 block min-w-0 w-full max-w-full rounded border bg-background px-2 py-3 text-sm" value={date} disabled={busy} onChange={e=>setDate(e.target.value)}/></label>
     {opportunity.frozen_until&&<p className="text-xs text-amber-700">Há congelamento até {opportunity.frozen_until}. Use Reagendar / descongelar para antecipar a retomada.</p>}
     <div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><Button className="h-auto min-h-12 whitespace-normal" disabled={busy||!date} onClick={()=>save(false)}>{busy?'Registrando…':'Registrar e permanecer'}</Button>{onNextAttendance&&<Button className="h-auto min-h-12 whitespace-normal" disabled={busy||!date} onClick={()=>save(true)}>Registrar e atender próximo</Button>}<Button className="min-h-12" variant="outline" disabled={busy} onClick={()=>{setAction(null);setError(null)}}>Escolher outro resultado</Button></div>
    </div>}
    {error&&<p role="alert" className="break-words text-sm text-destructive">{error}</p>}
   </DialogContent>
  </Dialog>
  {error&&!open&&<p role="alert" className="px-3 py-2 text-xs text-destructive">{error}</p>}
  {saved&&<p role="status" className="px-3 py-1 text-xs text-emerald-700">{saved}</p>}
 </div>;
}
