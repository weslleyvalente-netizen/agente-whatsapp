import {buildAttendanceWork,primaryAttendanceAction,type AttendanceWorkRow,type Operation} from '@aula-agente/shared';
export function nextAttendance<T extends AttendanceWorkRow>(rows:T[],currentContact:string,now:string):T|null {
 return buildAttendanceWork(rows.filter(row=>row.contact_id!==currentContact),now)[0]?.row??null;
}
export async function registerThenContinue(save:()=>Promise<unknown>,next?:()=>void|Promise<void>){
 await save();
 await next?.();
}
export function suggestedAttendanceActions(operation:Operation,stage:string):string[]{
 const primary=primaryAttendanceAction(operation,stage);
 const next=primary==='schedule' ? (['financing','contemplated_letter'].includes(operation)?'waiting_bank':'qualification') : primary;
 return [next,'waiting_customer','continue_later'];
}
