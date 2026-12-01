import type { SupabaseClient } from '@supabase/supabase-js';
import { samePhoneNumber, type AttendanceMessageState, type AttendanceSalesAction, type AttendanceWorkRow, type Opportunity } from '@aula-agente/shared';
import { fetchAllPages } from '../pagination.js';
import { OPPORTUNITY_LIST_COLUMNS } from './opportunities.js';
import { listIgnoredContacts } from './ignored-contacts.js';

export type AttendanceSalesRow = Opportunity & AttendanceWorkRow & { wa_contacts: { name: string | null; phone: string } | null };
export async function getSalesAttendanceCompletionReceipt(db:SupabaseClient,organizationId:string,opportunityId:string,requestId:string):Promise<{actor_id:string;completion_result:string|null;return_at:string}|null>{
 const {data,error}=await db.from('sales_attendance_actions').select('actor_id,completion_result,return_at').eq('organization_id',organizationId).eq('opportunity_id',opportunityId).eq('request_id',requestId).maybeSingle();
 if(error)throw error;return data;
}
export async function completeSalesAttendance(db:SupabaseClient,input:{organizationId:string;opportunityId:string;actorId:string;requestId:string;result:string;returnAt:string}):Promise<Opportunity>{
 const {data,error}=await db.rpc('complete_sales_attendance',{p_org:input.organizationId,p_opportunity:input.opportunityId,p_actor:input.actorId,p_request:input.requestId,p_result:input.result,p_return_at:input.returnAt});
 if(error)throw error;return data as Opportunity;
}
export async function recordAttendanceSalesAction(db: SupabaseClient, input: { organizationId: string; opportunityId: string; actorId: string; requestId: string; action: AttendanceSalesAction; returnAt: string }): Promise<Opportunity> {
 const { data, error } = await db.rpc('record_sales_attendance_action', { p_org: input.organizationId, p_opportunity: input.opportunityId, p_actor: input.actorId, p_request: input.requestId, p_action: input.action, p_return_at: input.returnAt });
 if (error) throw error;
 return data as Opportunity;
}
/** Filter owners before loading any message content. All independent reads are paginated and organization scoped. */
export async function getAttendanceSalesRows(db: SupabaseClient, org: string, owner?: string): Promise<AttendanceSalesRow[]> {
 const rows = await fetchAllPages<any>(async (from, to) => {
  let query = db.from('opportunities').select(`${OPPORTUNITY_LIST_COLUMNS.join(',')},wa_contacts(name,phone)`).eq('organization_id', org).eq('status', 'open');
  if (owner) query = query.eq('owner_id', owner);
  const { data, error } = await query.order('id').range(from, to); if (error) throw error; return data ?? [];
 });
 if (!rows.length) return [];
 const ignored = await listIgnoredContacts(db, org);
 const visible = rows.filter(o => !ignored.some(i => samePhoneNumber(i.phone, o.wa_contacts?.phone)));
 const contacts = [...new Set<string>(visible.map(o => o.contact_id))];
 const states: Array<AttendanceMessageState & { contact_id: string }> = [];
 const actions: Array<{ opportunity_id: string; return_at: string; created_at: string }> = [];
 const tasks: Array<{ opportunity_id: string | null; contact_id: string; due_date: string; due_time: string | null; commitment_kind: string | null; type: string; created_at: string; consolidated_pendencies: Array<{ type: string; due_date: string; added_at?: string }> }> = [];
 for (let i = 0; i < contacts.length; i += 100) {
  const batch = contacts.slice(i, i + 100);
  const ids = visible.filter(o => batch.includes(o.contact_id)).map(o => o.id);
  const [messages, logs, openTasks] = await Promise.all([
   db.rpc('sales_attendance_message_state', { p_org: org, p_contacts: batch }),
   fetchAllPages<any>(async (from, to) => { const { data, error } = await db.from('sales_attendance_actions').select('opportunity_id,return_at,created_at').eq('organization_id', org).in('opportunity_id', ids).order('created_at', { ascending: false }).order('request_id').range(from, to); if (error) throw error; return data ?? []; }),
   fetchAllPages<any>(async (from, to) => { const { data, error } = await db.from('tasks').select('opportunity_id,contact_id,due_date,due_time,commitment_kind,type,created_at,consolidated_pendencies').eq('organization_id', org).in('contact_id', batch).in('status', ['pending','in_progress','rescheduled']).order('id').range(from, to); if (error) throw error; return data ?? []; }),
  ]);
  if (messages.error) throw messages.error;
  states.push(...(messages.data ?? [])); actions.push(...logs); tasks.push(...openTasks);
 }
 const latest = new Map<string, {return_at:string;created_at:string}>(); for (const a of actions) if (!latest.has(a.opportunity_id)) latest.set(a.opportunity_id, a);
 return visible.map(o => ({ ...o, return_at: latest.get(o.id)?.return_at ?? null, action_at: latest.get(o.id)?.created_at ?? null,
  messages: states.filter(s => s.contact_id === o.contact_id),
  tasks: tasks.filter(t => t.opportunity_id === o.id || !t.opportunity_id && t.contact_id === o.contact_id).flatMap(t => t.consolidated_pendencies?.length ? t.consolidated_pendencies.map(p=>({...p,created_at:p.added_at??t.created_at,commitment_kind:t.commitment_kind})) : [{ type: t.type, due_date: t.due_date,due_time:t.due_time,commitment_kind:t.commitment_kind, created_at:t.created_at }]),
 }));
}
