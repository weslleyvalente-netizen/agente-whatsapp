import { describe, expect, it } from 'vitest';
import { primaryAttendanceAction, attendanceActionsFor, buildAttendanceWork, classifyAttendanceWork, needsAttendanceReply, suggestAttendanceReturn, type AttendanceWorkRow } from './sales-attendance.js';
import { DEFAULT_BUSINESS_CALENDAR } from './business-calendar.js';

const now = '2026-11-28T13:00:00Z';
const row = (extra: Partial<AttendanceWorkRow> = {}): AttendanceWorkRow => ({
 id: 'o1', contact_id: 'c1', operation: 'contemplated_letter', status: 'open', owner_id: 'u1',
 stage: 'proposal_sent', created_at: '2026-11-20T12:00:00Z', next_action_due_date: null,
 frozen_until: null, waiting_on_until: null, waiting_on: null, tasks: [], messages: [], ...extra,
});
describe('fila de cartas', () => {
 it('pergunta antiga continua exigindo resposta mesmo congelada; Nayara', () => {
  expect(classifyAttendanceWork(row({ frozen_until: '2026-12-10', messages: [{ conversation_id: 'v1', had_human_reply: true, pending_handoff_at: null, waiting_since: '2026-11-21T15:36:00Z', unanswered_contents: ['Tem como diminuir as parcelas?', 'Ou só nessa quantidade de X?'] }] }), now)).toMatchObject({ group: 'reply', since: '2026-11-21T15:36:00Z' });
 });
 it('handoff sem resposta confirmada fica novo mesmo se aceito pelo botão', () => {
  expect(classifyAttendanceWork(row({ messages: [{ conversation_id: 'v1', had_human_reply: false, pending_handoff_at: '2026-11-27T12:00:00Z', waiting_since: '2026-11-27T12:00:00Z', unanswered_contents: ['oi'] }] }), now).group).toBe('new');
 });
 it('resposta confirmada encerra espera mas mantém retorno vencido', () => {
  expect(classifyAttendanceWork(row({ next_action_due_date: '2026-11-27', return_at: '2026-11-27T11:00:00Z' }), now).group).toBe('followup');
 });
 it('atendimento sem nenhuma data volta para definir próximo passo no dia útil seguinte', () => {
  expect(classifyAttendanceWork(row({messages:[{conversation_id:'v',had_human_reply:true,latest_human_reply_at:'2026-11-26T15:00:00Z',waiting_since:null,pending_handoff_at:null,unanswered_contents:[]}]}),now)).toMatchObject({group:'followup',reason:'Definir próximo passo do atendimento'});
 });
 it('retorno futuro não cobra agora; pergunta em outra conversa prevalece', () => {
  const scheduled = row({ return_at: '2026-11-30T11:00:00Z', next_action_due_date: '2026-11-30' });
  expect(classifyAttendanceWork(scheduled, now).group).toBeNull();
  expect(classifyAttendanceWork({ ...scheduled, messages: [{ conversation_id: 'v2', had_human_reply: true, waiting_since: '2026-11-28T12:00:00Z', pending_handoff_at: null, unanswered_contents: ['preço'] }] }, now).group).toBe('reply');
 });
 it('não cobra tarefa de amanhã nem negócio fechado ou sem responsável', () => {
  expect(classifyAttendanceWork(row({ tasks: [{ due_date: '2026-11-30' }] }), now).group).toBeNull();
  expect(classifyAttendanceWork(row({ status: 'won', next_action_due_date: '2026-11-01' }), now).group).toBeNull();
  expect(classifyAttendanceWork(row({ owner_id: null, next_action_due_date: '2026-11-01' }), now).group).toBeNull();
 });
 it('não inventa necessidade humana quando só a IA está qualificando', () => {
  expect(classifyAttendanceWork(row({ messages: [{ conversation_id: 'v', had_human_reply: false, pending_handoff_at: null, waiting_since: '2026-11-27T12:00:00Z', unanswered_contents: ['Qual o preço?'] }] }), now).group).toBeNull();
 });
 it('recusa explícita mais recente não gera retomada automática; retorno manual posterior pode valer', () => {
  const refused=row({next_action_due_date:'2026-11-27',messages:[{conversation_id:'v',had_human_reply:true,latest_human_reply_at:'2026-11-25T12:00:00Z',latest_customer_at:'2026-11-26T12:00:00Z',latest_customer_content:'Já comprei',pending_handoff_at:null,waiting_since:'2026-11-26T12:00:00Z',unanswered_contents:['Já comprei','Qual preço?']}]});
  expect(classifyAttendanceWork(refused,now).group).toBeNull();
  expect(classifyAttendanceWork({...refused,action_at:'2026-11-27T12:00:00Z'},now).group).toBe('followup');
 });
 it('uma linha por contato prioriza resposta e preserva negócios relacionados', () => {
  const result = buildAttendanceWork([row({ next_action_due_date: '2026-11-27' }), row({ id: 'o2', messages: [{ conversation_id: 'v', had_human_reply: true, pending_handoff_at: null, waiting_since: '2026-11-27T12:00:00Z', unanswered_contents: ['entrada de quanto?'] }] })], now);
  expect(result).toHaveLength(1); expect(result[0].row.id).toBe('o2'); expect(result[0].related.map(x => x.id)).toEqual(['o1', 'o2']);
 });
 it('não inclui contatos ignorados na fila', () => {
  expect(buildAttendanceWork([row({ ignored: true })], now)).toEqual([]);
 });
});
describe('conteúdo e calendário', () => {
 it.each(['ok', 'Obrigada, tenha um ótimo dia!', '👍', 'Pode deixar para depois, obrigada'])('cortesia/adiamento não vira pergunta: %s', text => expect(needsAttendanceReply([text])).toBe(false));
 it.each(['preço', 'Quero', 'Uns 2 mil', '[audio]', 'ok, mas a entrada pode ser menor?', null])('não perde pedido curto ou desconhecido: %s', text => expect(needsAttendanceReply([text])).toBe(true));
 it('não deixa agradecimento apagar pergunta anterior', () => expect(needsAttendanceReply(['Obrigado', 'Posso usar no trator?'])).toBe(true));
 it('retorno na abertura do próximo dia útil, pulando fim de semana e feriado', () => {
  expect(suggestAttendanceReturn(new Date('2026-11-27T12:00:00Z'), DEFAULT_BUSINESS_CALENDAR)).toBe('2026-11-30T11:00:00.000Z');
  expect(suggestAttendanceReturn(new Date('2026-11-27T12:00:00Z'), { ...DEFAULT_BUSINESS_CALENDAR, closedDates: ['2026-11-30'] })).toBe('2026-12-01T11:00:00.000Z');
 });
});

it.each(['vehicle_sale','consortium','financing','libera_cred','contemplated_letter'])('fila de três grupos inclui %s', operation => {
 expect(classifyAttendanceWork(row({operation,next_action_due_date:'2026-11-27'}),now).group).toBe('followup');
});
it.each(['Sim','Isso','Quero'])('aceite curto %s não some após proposta', text => {
 expect(classifyAttendanceWork(row({return_at:'2026-11-30T11:00:00Z',messages:[{conversation_id:'v',had_human_reply:true,pending_handoff_at:null,waiting_since:'2026-11-28T12:00:00Z',unanswered_contents:[text]}]}),now).group).toBe('reply');
});
it('reagendamento posterior no negócio substitui horário antigo do log',()=>{
 expect(classifyAttendanceWork(row({return_at:'2026-11-27T11:00:00Z',next_action_due_date:'2026-11-30'}),now).group).toBeNull();
 expect(classifyAttendanceWork(row({return_at:'2026-11-30T11:00:00Z',next_action_due_date:'2026-11-27'}),now).group).toBe('followup');
});
it('histórico truncado fica para revisão, sem concluir pergunta por falta de texto',()=>{
 expect(classifyAttendanceWork(row({messages:[{conversation_id:'v',had_human_reply:true,pending_handoff_at:null,waiting_since:'2026-11-20T12:00:00Z',unanswered_contents:['Obrigado'],unanswered_truncated:true}]}),now).group).toBe('reply');
});
it('ações são específicas do funil e cartas não mostram análise bancária',()=>{
 expect(attendanceActionsFor('contemplated_letter').map(a=>a.label)).toContain('Enviei opções');
 expect(attendanceActionsFor('contemplated_letter').map(a=>a.id)).not.toContain('bank_analysis');
 expect(attendanceActionsFor('consortium').map(a=>a.label)).toContain('Enviei simulação');
 expect(attendanceActionsFor('vehicle_sale').map(a=>a.label)).toContain('Enviei proposta');
});
it('aprovação e reprovação de financiamento são ramos, não etapas consecutivas',()=>{
 expect(primaryAttendanceAction('financing','conditions_approved_negotiation')).toBe('formalization');
 expect(primaryAttendanceAction('financing','bank_analysis')).toBe('schedule');
});
it.each([['vehicle_sale','formalization'],['consortium','membership'],['contemplated_letter','analysis_transfer']] as const)('última etapa de %s deixa fechamento explícito', (operation,stage)=>{
 expect(primaryAttendanceAction(operation,stage)).toBe('won');
});
it('retorno para hoje às 15h não vence às 10h pelo espelho de waiting_on_until',()=>{
 const scheduled=row({return_at:'2026-11-28T18:00:00Z',next_action_due_date:'2026-11-28',waiting_on_until:'2026-11-28'});
 expect(classifyAttendanceWork(scheduled,'2026-11-28T13:00:00Z').group).toBeNull();
 expect(classifyAttendanceWork(scheduled,'2026-11-28T18:00:00Z').group).toBe('followup');
});
it('reagendamento substitui lembrete antigo do mesmo acompanhamento e preserva documento pendente',()=>{
 const scheduled=row({action_at:'2026-11-28T12:00:00Z',return_at:'2026-11-28T18:00:00Z',next_action_due_date:'2026-11-28',tasks:[{type:'customer_nudge',due_date:'2026-11-27',created_at:'2026-11-26T12:00:00Z'}]});
 expect(classifyAttendanceWork(scheduled,'2026-11-28T13:00:00Z').group).toBeNull();
 expect(classifyAttendanceWork({...scheduled,tasks:[{type:'awaiting_customer_cpf',due_date:'2026-11-27',created_at:'2026-11-26T12:00:00Z'}]},'2026-11-28T13:00:00Z').group).toBe('followup');
});
it('promessa explícita de retorno é preservada e respeita a hora combinada',()=>{
 const scheduled=row({action_at:'2026-11-28T12:00:00Z',return_at:'2026-11-30T18:00:00Z',next_action_due_date:'2026-11-30',tasks:[{type:'return_customer',commitment_kind:'return_customer',due_date:'2026-11-28',due_time:'15:00:00',created_at:'2026-11-26T12:00:00Z'}]});
 expect(classifyAttendanceWork(scheduled,'2026-11-28T13:00:00Z').group).toBeNull();
 expect(classifyAttendanceWork(scheduled,'2026-11-28T18:00:00Z').group).toBe('followup');
});
it('negócio com dono e pedido real não fica indefinidamente só com a IA sem primeiro atendimento',()=>{
 const lead=row({created_at:'2026-11-10T12:00:00Z',messages:[{conversation_id:'v',had_human_reply:false,pending_handoff_at:null,waiting_since:'2026-11-11T12:00:00Z',latest_customer_at:'2026-11-11T12:00:00Z',latest_customer_content:'Quero uma carta para comprar um carro',unanswered_contents:['Quero uma carta para comprar um carro']}]});
 expect(classifyAttendanceWork(lead,now)).toMatchObject({group:'new',reason:'Revisar primeiro atendimento'});
});
it('primeiro atendimento em qualificação pela IA aguarda próximo dia útil e respeita retorno futuro',()=>{
 const lead=row({messages:[{conversation_id:'v',had_human_reply:false,pending_handoff_at:null,waiting_since:'2026-11-27T12:00:00Z',latest_customer_at:'2026-11-27T12:00:00Z',unanswered_contents:['Quero uma carta']} ]});
 expect(classifyAttendanceWork(lead,'2026-11-27T15:00:00Z').group).toBeNull();
 expect(classifyAttendanceWork(lead,'2026-11-30T12:00:00Z').group).toBe('new');
 expect(classifyAttendanceWork({...lead,frozen_until:'2026-12-10'},'2026-11-30T12:00:00Z').group).toBeNull();
});
it('negócio aberto sem tarefa ou retorno volta para revisão mesmo com conversa já encerrada',()=>{
 expect(classifyAttendanceWork(row({messages:[],last_interaction_at:'2026-11-05T12:00:00Z'}),now)).toMatchObject({group:'followup',reason:'Definir próximo passo do negócio'});
 expect(classifyAttendanceWork(row({messages:[],last_interaction_at:'2026-11-27T12:00:00Z'}),'2026-11-27T13:00:00Z').group).toBeNull();
});
it('não cobra primeiro atendimento só por clique de anúncio ou cortesia da IA',()=>{
 const lead=row({messages:[{conversation_id:'v',had_human_reply:false,pending_handoff_at:null,waiting_since:'2026-11-10T12:00:00Z',latest_customer_at:'2026-11-10T12:00:00Z',unanswered_contents:['[Cliente veio de um anúncio: Cartas]', 'Obrigado']} ]});
 expect(classifyAttendanceWork(lead,now).group).toBeNull();
});
it('preserva recusa de conversa encerrada em vez de gerar retomada comercial',()=>{
 const closed=row({last_interaction_at:'2026-11-05T12:00:00Z',messages:[{conversation_id:'v',conversation_status:'resolved',had_human_reply:true,pending_handoff_at:null,waiting_since:'2026-11-05T12:00:00Z',latest_customer_content:'Não tenho interesse',latest_customer_at:'2026-11-05T12:00:00Z',unanswered_contents:['Não tenho interesse']} ]});
 expect(classifyAttendanceWork(closed,now).group).toBeNull();
 const accepted={...closed,messages:[{...closed.messages[0],latest_customer_content:'Qual a entrada?',unanswered_contents:['Qual a entrada?']}]};
 expect(classifyAttendanceWork(accepted,now)).toMatchObject({group:'followup',reason:'Definir próximo passo do negócio'});
});
