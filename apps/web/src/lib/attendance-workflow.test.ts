import {expect,it,vi} from 'vitest';
import {nextAttendance,registerThenContinue,suggestedAttendanceActions} from './attendance-workflow';
const row=(id:string,contact_id=id)=>({id,contact_id,operation:'vehicle_sale',status:'open',owner_id:'seller',stage:'qualification',created_at:'2026-12-01T10:00:00Z',next_action_due_date:'2026-12-01',frozen_until:null,waiting_on_until:null,waiting_on:null,tasks:[],messages:[]});
it('escolhe resposta antes de retorno e exclui todos negócios do contato atual',()=>{
 const rows=[row('saved','a'),row('same','a'),row('follow'),{...row('reply'),messages:[{conversation_id:'v',had_human_reply:true,pending_handoff_at:null,waiting_since:'2026-12-01T12:00:00Z',unanswered_contents:['Qual entrada?']}]}];
 expect(nextAttendance(rows,'a','2026-12-01T13:00:00Z')?.id).toBe('reply');
 expect(nextAttendance([row('saved','a')],'a','2026-12-01T13:00:00Z')).toBeNull();
});
it('não troca cliente quando registro falha e continua apenas depois do sucesso',async()=>{
 const next=vi.fn();
 await expect(registerThenContinue(async()=>{throw Error('falha')},next)).rejects.toThrow('falha');expect(next).not.toHaveBeenCalled();
 const order:string[]=[];await registerThenContinue(async()=>{order.push('saved')},async()=>{order.push('next')});expect(order).toEqual(['saved','next']);
});
it('reduz escolhas sem misturar ações de outros produtos',()=>{
 expect(suggestedAttendanceActions('financing','bank_analysis')).toEqual(['waiting_bank','waiting_customer','continue_later']);
 expect(suggestedAttendanceActions('contemplated_letter','analysis_transfer')).toEqual(['won','waiting_customer','continue_later']);
 expect(suggestedAttendanceActions('financing','qualification')).toEqual(['documentation','waiting_customer','continue_later']);
 expect(suggestedAttendanceActions('contemplated_letter','compatible_letter_search')).toEqual(['proposal_sent','waiting_customer','continue_later']);
});
