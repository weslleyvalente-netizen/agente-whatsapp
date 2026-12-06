import { FUNNEL_STAGES, OPERATIONS } from './constants.js';
import type { Operation } from './types/opportunity.js';
import { DEFAULT_BUSINESS_CALENDAR, nextBusinessOpening, type BusinessCalendar } from './business-calendar.js';

export const ATTENDANCE_WORK_LABELS = { new: 'Novos para atender', reply: 'Preciso responder', followup: 'Retomar hoje' } as const;
export type AttendanceWorkGroup = keyof typeof ATTENDANCE_WORK_LABELS;
export type AttendanceSalesAction = string;
export const ATTENDANCE_ACTIONS: Record<string, { label: string; stage: string | null }> = {
 qualification: {label:'Defini o perfil',stage:'qualification'},
 compatible_letter_search: {label:'Buscar carta',stage:'compatible_letter_search'},
 proposal_sent: {label:'Enviei proposta',stage:'proposal_sent'},
 analysis_transfer: {label:'Iniciar análise/transferência',stage:'analysis_transfer'},
 simulation_sent: {label:'Enviei simulação',stage:'simulation_sent'},
 negotiation: {label:'Iniciar negociação',stage:'negotiation'},
 formalization: {label:'Iniciar formalização',stage:'formalization'},
 decision_negotiation: {label:'Iniciar negociação',stage:'decision_negotiation'},
 membership: {label:'Iniciar adesão',stage:'membership'},
 documentation: {label:'Solicitei documentos',stage:'documentation'},
 awaiting_simulation: {label:'Solicitar simulação',stage:'awaiting_simulation'},
 bank_analysis: {label:'Enviei para análise bancária',stage:'bank_analysis'},
 conditions_approved_negotiation: {label:'Registrar aprovação',stage:'conditions_approved_negotiation'},
 financing_rejected: {label:'Registrar reprovação',stage:'financing_rejected'},
 plan_term_presented: {label:'Apresentei plano e parcelas',stage:'plan_term_presented'},
 decision_objections: {label:'Tratar dúvidas e objeções',stage:'decision_objections'},
 schedule: {label:'Agendar retorno',stage:null},
};
export function attendanceActionsFor(operation: Operation) {
 return [...FUNNEL_STAGES[operation].filter(stage=>stage!=='interest_received'), 'schedule'].map(id=>({id,...ATTENDANCE_ACTIONS[id],label:operation==='contemplated_letter'&&id==='proposal_sent'?'Enviei opções':ATTENDANCE_ACTIONS[id].label}));
}
export function primaryAttendanceAction(operation: Operation, stage: string): string {
 if(['formalization','membership','analysis_transfer'].includes(stage))return 'won';
 if(operation==='financing'&&stage==='conditions_approved_negotiation')return 'formalization';
 if(operation==='financing'&&['bank_analysis','financing_rejected'].includes(stage))return 'schedule';
 const stages=FUNNEL_STAGES[operation];return stages[stages.indexOf(stage)+1]??'schedule';
}
export interface AttendanceMessageState {
 conversation_id: string;
 conversation_status?: string;
 had_human_reply: boolean;
 latest_human_reply_at?: string | null;
 latest_customer_content?: string | null;
 latest_customer_at?: string | null;
 latest_failed_human_at?: string | null;
 pending_handoff_at: string | null;
 waiting_since: string | null;
 unanswered_contents: Array<string | null>;
 unanswered_truncated?: boolean;
}
export interface AttendanceWorkRow {
 id: string; contact_id: string; operation: string; status: string; owner_id: string | null;
 stage: string; created_at: string; next_action_due_date: string | null; next_action?: string | null;
 frozen_until: string | null; waiting_on_until: string | null; waiting_on: string | null;
 return_at?: string | null; ignored?: boolean;
 action_at?: string | null;
 business_calendar?: BusinessCalendar;
 last_interaction_at?: string | null;
 tasks: Array<{ due_date: string; due_time?: string | null; type?: string; created_at?: string; commitment_kind?: string | null }>;
 messages: AttendanceMessageState[];
}
const normalized = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
/** Conservative: unknown media and short commercial replies remain visible. No broad length threshold. */
export function needsAttendanceReply(contents: Array<string | null>): boolean {
 return contents.some(text => {
  if (text == null) return true;
  if (text.startsWith('[Cliente veio de um anúncio:')) return false;
  if (/\?|\d|^\[(?:audio|image|imagem|document|video)/i.test(text.trim())) return true;
  const s = normalized(text);
  if (!s) return false;
  if (/^(?:pode deixar para depois|deixa para depois|nao tenho interesse|desisti|ja comprei|pode encerrar)(?: obrigad[oa])?$/.test(s)) return false;
  const courtesy = /^(?:(?:ok+|okay|blz|beleza|valeu|vlw|obrigad[oa]s?|certo|combinado|show|top|entendi|tudo bem|bom dia|boa tarde|boa noite|oi|ola|opa|tenha um otimo dia|tenha uma otima tarde|pra voces tambem|para voces tambem)\s*)+$/;
  return !courtesy.test(s);
 });
}
export function classifyAttendanceWork(row: AttendanceWorkRow, now: string): { group: AttendanceWorkGroup | null; reason: string; since: string } {
 const none = { group: null, reason: 'Na carteira / retorno futuro', since: row.created_at };
 if (!OPERATIONS.includes(row.operation as Operation) || row.status !== 'open' || !row.owner_id || row.ignored) return none;
 const refused = (m: AttendanceMessageState) => /^(?:ja comprei|desisti|nao tenho interesse|pode encerrar|pode deixar para depois|deixa para depois)(?: obrigad[oa])?$/.test(normalized(m.latest_customer_content ?? ''));
 const declined = (m: AttendanceMessageState) => refused(m) && !(row.action_at && m.latest_customer_at && row.action_at > m.latest_customer_at);
 const currentMessages=row.messages.filter(m=>!m.conversation_status||['open','waiting'].includes(m.conversation_status));
 const activeMessages = currentMessages.filter(m=>!declined(m));
 const failedSend = activeMessages.filter(m=>m.latest_failed_human_at).sort((a,b)=>a.latest_failed_human_at!.localeCompare(b.latest_failed_human_at!))[0];
 if (failedSend) return { group: 'reply', reason: 'Mensagem não enviada · revisar e tentar novamente', since: failedSend.latest_failed_human_at! };
 const finalCallTasks=row.tasks.filter(t=>t.type==='final_call').sort((a,b)=>(a.created_at??'').localeCompare(b.created_at??''));
 const finalCall=finalCallTasks.at(-1);
 if(finalCall?.created_at){
  const response=currentMessages.filter(m=>m.latest_customer_at&&Date.parse(m.latest_customer_at)>Date.parse(finalCall.created_at!))
   .sort((a,b)=>Date.parse(b.latest_customer_at!)-Date.parse(a.latest_customer_at!))
   .find(m=>!m.latest_human_reply_at||Date.parse(m.latest_human_reply_at)<Date.parse(m.latest_customer_at!));
  if(response?.latest_customer_at)return {group:'reply',reason:'Cliente respondeu após as tentativas da IA · atender agora',since:response.latest_customer_at};
 }
 const latestClosed=row.messages.filter(m=>!!m.conversation_status&&!['open','waiting'].includes(m.conversation_status)).sort((a,b)=>Date.parse(b.latest_customer_at??b.latest_human_reply_at??row.created_at)-Date.parse(a.latest_customer_at??a.latest_human_reply_at??row.created_at))[0];
 if (currentMessages.length && !activeMessages.length || !currentMessages.length && latestClosed && declined(latestClosed)) return { ...none, reason:'Revisar encerramento ou adiamento na carteira' };
 const waiting = activeMessages.filter(m => !refused(m) && m.waiting_since && (m.had_human_reply || m.pending_handoff_at) && (!m.had_human_reply || m.unanswered_truncated || needsAttendanceReply(m.unanswered_contents)))
  .sort((a, b) => a.waiting_since!.localeCompare(b.waiting_since!));
 const reply = waiting.find(m => m.had_human_reply);
 if (reply) return { group: 'reply', reason: 'Cliente aguardando resposta', since: reply.waiting_since! };
 const pending = waiting[0] ?? activeMessages.find(m => !refused(m) && !m.had_human_reply && m.pending_handoff_at);
 if (pending) return { group: 'new', reason: 'Sem primeiro atendimento confirmado', since: pending.pending_handoff_at ?? pending.waiting_since ?? row.created_at };
 const calendar = row.business_calendar ?? DEFAULT_BUSINESS_CALENDAR;
 const today = new Date(now).toLocaleDateString('en-CA', { timeZone: calendar.timeZone });
 if (row.frozen_until && row.frozen_until > today) return none;
 const coveredFollowups = new Set(['customer_nudge','customer_unresponsive','proposal_followup','stalled_negotiation','vehicle_followup','consortium_followup','financing_followup','libera_cred_resumption','return_customer','scheduled_callback','final_call']);
 const localTime=new Intl.DateTimeFormat('en-GB',{timeZone:calendar.timeZone,hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date(now));
 if(finalCall && (finalCall.due_date<today || finalCall.due_date===today && (!finalCall.due_time || finalCall.due_time<=localTime)))return {group:'followup',reason:'Ligar para o cliente · tentativa final após a cadência da IA',since:finalCall.created_at??`${finalCall.due_date}T00:00:00-03:00`};
 const due = row.tasks.filter(t=>!(t.commitment_kind!=='return_customer' && row.action_at && row.return_at && row.next_action_due_date && t.created_at && Date.parse(t.created_at)<=Date.parse(row.action_at) && coveredFollowups.has(t.type??'')))
  .filter(t=>t.due_date<today || t.due_date===today && (!t.due_time || t.due_time<=localTime)).map(t => t.due_date).sort()[0];
 // Exact scheduled time takes precedence over its date-only mirror on the opportunity.
 const exactReturn = row.return_at && new Date(row.return_at).toLocaleDateString('en-CA',{timeZone:calendar.timeZone})===row.next_action_due_date ? row.return_at : null;
 const returnDue = exactReturn ? Date.parse(exactReturn) <= Date.parse(now) : !!row.next_action_due_date && row.next_action_due_date <= today;
 const waitingDue = !!row.waiting_on_until && row.waiting_on_until <= today && !(exactReturn && row.waiting_on_until===row.next_action_due_date && Date.parse(exactReturn)>Date.parse(now));
 if (due || returnDue || waitingDue || row.frozen_until && row.frozen_until <= today) return {
  group: 'followup', reason: row.next_action || 'Retomar atendimento',
  since: due ? `${due}T00:00:00-03:00` : exactReturn ?? `${row.waiting_on_until ?? row.next_action_due_date ?? row.frozen_until}T00:00:00-03:00`,
 };
 if (!row.return_at && !row.next_action_due_date && !row.waiting_on_until && !row.frozen_until && !row.tasks.length) {
  // A failed/missing handoff must not strand an owned business indefinitely.
  // Give the AI the current business day to qualify; review real interest next business opening.
  const unserved = activeMessages.filter(m=>!m.had_human_reply && !m.pending_handoff_at && (m.unanswered_truncated || needsAttendanceReply(m.unanswered_contents ?? [])))
   .map(m=>({message:m,reviewAt:suggestAttendanceReturn(new Date(m.latest_customer_at ?? m.waiting_since ?? row.created_at),calendar)}))
   .filter(m=>Date.parse(m.reviewAt)<=Date.parse(now)).sort((a,b)=>Date.parse(a.reviewAt)-Date.parse(b.reviewAt))[0];
  if(unserved)return {group:'new',reason:'Revisar primeiro atendimento',since:unserved.reviewAt};
  const human = activeMessages.map(m=>m.latest_human_reply_at).filter((at):at is string=>!!at).sort().at(-1);
  if (human) {
   const followup = suggestAttendanceReturn(new Date(human),calendar);
   if (followup<=now) return { group:'followup',reason:'Definir próximo passo do atendimento',since:followup };
  }
  // Closing a conversation does not close its business. Keep the seller's next step explicit.
  if(!activeMessages.length){
   const reviewAt=suggestAttendanceReturn(new Date(row.last_interaction_at ?? row.created_at),calendar);
   if(Date.parse(reviewAt)<=Date.parse(now))return {group:'followup',reason:'Definir próximo passo do negócio',since:reviewAt};
  }
 }
 return none;
}
export function buildAttendanceWork<T extends AttendanceWorkRow>(rows: T[], now: string): Array<{ row: T; related: T[]; group: AttendanceWorkGroup; reason: string; since: string }> {
 const contacts = new Map<string, T[]>();
 for (const row of rows) {
  if (!OPERATIONS.includes(row.operation as Operation) || row.status !== 'open' || row.ignored) continue;
  const list = contacts.get(row.contact_id) ?? []; list.push(row); contacts.set(row.contact_id, list);
 }
 const rank = { reply: 0, new: 1, followup: 2 };
 return [...contacts.values()].flatMap(related => {
  const candidates = related.map(row => ({ row, ...classifyAttendanceWork(row, now) })).filter(c => c.group !== null);
  candidates.sort((a, b) => rank[a.group!] - rank[b.group!] || a.since.localeCompare(b.since) || a.row.id.localeCompare(b.row.id));
  const chosen = candidates[0]; return chosen ? [{ ...chosen, group: chosen.group!, related }] : [];
 }).sort((a, b) => rank[a.group] - rank[b.group] || a.since.localeCompare(b.since) || a.row.id.localeCompare(b.row.id));
}
/** First opening on a later local date: skips lunch breaks on the same day, weekends and holidays. */
export function suggestAttendanceReturn(now: Date, calendar: BusinessCalendar): string {
 const today = now.toLocaleDateString('en-CA', { timeZone: calendar.timeZone });
 let cursor = now;
 for (let n = 0; n < 1000; n++) {
  const opening = nextBusinessOpening(cursor, calendar);
  if (!opening) break;
  if (opening.toLocaleDateString('en-CA', { timeZone: calendar.timeZone }) > today) return opening.toISOString();
  cursor = opening;
 }
 throw new Error('Calendário sem próxima abertura disponível');
}
