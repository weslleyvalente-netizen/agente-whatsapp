"use client";
import { useMemo, useState } from 'react';
import { OPERATION_LABELS, type Operation, buildAttendanceWork, classifyAttendanceWork, formatWaiting, FUNNEL_STAGE_LABELS, ATTENDANCE_WORK_LABELS, type AttendanceWorkRow } from '@aula-agente/shared';
import { Button } from '@/components/ui/button';
import { User } from 'lucide-react';
export type AttendanceBoardRow = AttendanceWorkRow & { owner_name?:string|null;wa_contacts?: { name:string|null;phone:string }|null };
export function AttendanceSalesBoardView<T extends AttendanceBoardRow>({ rows, now, onOpen }: { rows:T[];now:string;onOpen:(row:T)=>void }) {
 const work=useMemo(()=>buildAttendanceWork(rows,now),[rows,now]);
 const [selectedGroup,setSelectedGroup]=useState<keyof typeof ATTENDANCE_WORK_LABELS|null>(null);
 const activeGroup=selectedGroup??(work.some(item=>item.group==='reply')?'reply':work.some(item=>item.group==='new')?'new':'followup');
 const actionable=new Set(work.map(c=>c.row.contact_id));
 const later=rows.filter(r=>!actionable.has(r.contact_id));
 const unowned=rows.filter(r=>!r.owner_id);
 function card(row:T,reason:string,since?:string) {
  return <div key={row.id} className="rounded-xl border bg-background p-4 shadow-sm">
   <div className="flex items-start justify-between gap-2"><p className="min-w-0 break-words font-semibold">{row.wa_contacts?.name||row.wa_contacts?.phone||'Cliente sem nome'}</p><span title={row.owner_id?'Vendedor responsável':'Negócio sem vendedor responsável'} className={`inline-flex max-w-[45%] shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${row.owner_id?'bg-muted/30 text-muted-foreground':'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200'}`}><User className="size-3 shrink-0" aria-hidden="true"/><span className="truncate">{row.owner_id?row.owner_name?.trim()||'Vendedor responsável':'Sem vendedor'}</span></span></div>
   <p className="mt-2 text-sm font-medium">{reason}</p>
   {since&&<p className="mt-1 text-xs text-muted-foreground">Aguardando há {formatWaiting(Math.max(0,(Date.parse(now)-Date.parse(since))/60000))}</p>}
   <p className="mt-2 text-xs text-muted-foreground">{OPERATION_LABELS[row.operation as Operation]} · {FUNNEL_STAGE_LABELS[row.stage]??row.stage}</p>
   <Button className="mt-4 min-h-10 w-full" onClick={()=>onOpen(row)}>Abrir atendimento</Button>
  </div>;
 }
 return <section aria-label="Fila de atendimento" className="space-y-4">
  <div><h2 className="text-lg font-semibold">Atender agora · todos os funis</h2><p className="text-sm text-muted-foreground">Os cartões se organizam pelas ações pendentes. As etapas comerciais continuam no negócio.</p></div>
  <nav aria-label="Escolher fila de atendimento" className="sticky top-0 z-10 grid grid-cols-3 gap-1 rounded-xl border bg-background p-1 md:hidden">{(Object.keys(ATTENDANCE_WORK_LABELS) as Array<keyof typeof ATTENDANCE_WORK_LABELS>).map(group=><Button key={group} variant={activeGroup===group?'default':'ghost'} className="h-auto min-h-14 min-w-0 flex-col whitespace-normal px-1 py-2 text-xs" aria-pressed={activeGroup===group} onClick={()=>setSelectedGroup(group)}>{ATTENDANCE_WORK_LABELS[group]}<span>{work.filter(item=>item.group===group).length}</span></Button>)}</nav>
  <div className="grid items-start gap-4 md:grid-cols-3">
   {(Object.keys(ATTENDANCE_WORK_LABELS) as Array<keyof typeof ATTENDANCE_WORK_LABELS>).map(group=>{
    const items=work.filter(i=>i.group===group);
    const recent=items.filter(i=>Date.parse(now)-Date.parse(i.since)<=7*86400000);
    const older=items.filter(i=>Date.parse(now)-Date.parse(i.since)>7*86400000);
    const renderItem=(i:typeof items[number])=><div key={i.row.contact_id}>{card(i.row,i.reason,i.since)}{i.related.length>1&&<details className="px-2 py-2 text-xs"><summary className="cursor-pointer">{i.related.length} negócios deste cliente</summary>{i.related.map(r=><button key={r.id} type="button" className="block py-2 text-left underline" onClick={()=>onOpen(r)}>{FUNNEL_STAGE_LABELS[r.stage]??r.stage} · {classifyAttendanceWork(r,now).reason}</button>)}</details>}</div>;
    return <section key={group} aria-label={ATTENDANCE_WORK_LABELS[group]} className={`${activeGroup===group?'block':'hidden'} min-w-0 rounded-2xl bg-muted/40 p-3 md:block`}>
     <h3 className="mb-3 flex items-center justify-between gap-2 text-sm font-semibold">{ATTENDANCE_WORK_LABELS[group]}<span className="rounded-full bg-background px-2 py-1 text-xs">{items.length}</span></h3>
     <div className="space-y-3 pr-1 md:max-h-[65vh] md:overflow-y-auto">
      {recent.map(renderItem)}
      {older.length>0&&<details open={recent.length===0} className="rounded-lg border border-amber-200 p-2"><summary className="cursor-pointer text-xs font-medium">Pendências anteriores · mais de 7 dias ({older.length})</summary><div className="mt-3 space-y-3">{older.map(renderItem)}</div></details>}
      {!items.length&&<p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">Nenhum atendimento pendente aqui.</p>}
     </div>
    </section>;
   })}
  </div>
  {unowned.length>0&&<p role="status" className="rounded-lg border border-amber-300 p-3 text-sm">{unowned.length} negócio(s) sem responsável. Atribua no negócio para entrar na fila do vendedor.</p>}
  <details className="rounded-xl border p-3"><summary className="cursor-pointer text-sm font-medium">Carteira e retornos futuros ({later.length})</summary><p className="my-2 text-xs text-muted-foreground">Retornos aparecem na fila quando vencem. Uma nova pergunta volta a pedir resposta.</p><div className="grid gap-3 md:grid-cols-3">{later.map(r=>card(r,r.return_at?`Retorno: ${new Date(r.return_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}`:r.next_action||'Revisar próximo passo'))}</div></details>
 </section>;
}
