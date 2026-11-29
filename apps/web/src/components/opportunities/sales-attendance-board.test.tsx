import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AttendanceSalesBoardView } from './sales-attendance-board';
import { AttendanceActionBarView } from './sales-attendance-actions';
import type { AttendanceWorkRow } from '@aula-agente/shared';
const base: AttendanceWorkRow & { wa_contacts: { name: string; phone: string } } = { id:'o',contact_id:'c',operation:'contemplated_letter',status:'open',owner_id:'u',stage:'proposal_sent',created_at:'2026-11-20T12:00:00Z',next_action_due_date:null,frozen_until:null,waiting_on_until:null,waiting_on:null,tasks:[],messages:[],wa_contacts:{name:'Cliente exemplo',phone:'5562000000000'} };
it('mostra os três grupos sem drag e preserva carteira fora das colunas', () => {
 const html = renderToStaticMarkup(<AttendanceSalesBoardView rows={[{...base,messages:[{conversation_id:'v',had_human_reply:true,pending_handoff_at:null,waiting_since:'2026-11-21T12:00:00Z',unanswered_contents:['Qual entrada?']}]}]} now="2026-11-28T12:00:00Z" onOpen={()=>{}} />);
 expect(html).toContain('Novos para atender'); expect(html).toContain('Preciso responder'); expect(html).toContain('Retomar hoje'); expect(html).toContain('Cliente exemplo'); expect(html).toContain('Abrir atendimento'); expect(html).toContain('Carteira e retornos futuros'); expect(html).not.toContain('draggable="true"');
});
it('ações no ponto de resposta distinguem declaração de envio e etapa comercial', () => {
 const html = renderToStaticMarkup(<AttendanceActionBarView stage="compatible_letter_search" busy={false} onAction={()=>{}} onCloseDeal={()=>{}} />);
 expect(html).toContain('Enviei opções'); expect(html).toContain('Agendar retorno'); expect(html).toContain('Busca de carta compatível'); expect(html).toContain('Mais ações'); expect(html).not.toContain('Mensagem enviada com sucesso');
});
it('passivo antigo continua acessível sem esconder mensagens recentes na mesma coluna',()=>{
 const messages=(since:string)=>[{conversation_id:'v',had_human_reply:true,pending_handoff_at:null,waiting_since:since,unanswered_contents:['Qual a entrada?']}];
 const html=renderToStaticMarkup(<AttendanceSalesBoardView rows={[{...base,id:'old',contact_id:'old',wa_contacts:{name:'Cliente antigo',phone:'1'},messages:messages('2026-11-10T12:00:00Z')},{...base,id:'recent',contact_id:'recent',wa_contacts:{name:'Cliente recente',phone:'2'},messages:messages('2026-11-28T12:00:00Z')}]} now="2026-11-28T13:00:00Z" onOpen={()=>{}}/>);
 expect(html).toContain('Pendências anteriores');expect(html.indexOf('Cliente recente')).toBeLessThan(html.indexOf('Cliente antigo'));
});
