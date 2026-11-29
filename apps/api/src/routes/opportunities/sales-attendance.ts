import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isValidStage, isBusinessOpen, resolveBusinessCalendar, suggestAttendanceReturn } from '@aula-agente/shared';
import { getAdminClient, getAttendanceSalesRows, getOpportunityById, getOrganizationById, recordAttendanceSalesAction, listSalesReps } from '@aula-agente/database';
import { isManager } from '../../lib/lead-visibility.js';

const actionSchema = z.object({ request_id: z.string().uuid(), action: z.string().min(1).max(60), return_at: z.string().datetime({ offset: true }).optional() });
/** Registered inside opportunityRoutes' authenticated scope. */
export default async function salesAttendanceRoutes(app: FastifyInstance) {
 app.get<{ Params: { organizationId: string } }>('/organizations/:organizationId/sales-attendance', async (request, reply) => {
  const orgId = request.params.organizationId;
  const member = request.user.memberships.find(m => m.organization_id === orgId);
  if (!member) return reply.status(403).send({ error: 'Access denied' });
  const db = getAdminClient(); const org = await getOrganizationById(db, orgId);
  if (org.settings.sales_attendance_pilot_enabled !== true) return { enabled: false, rows: [] };
  const calendar = resolveBusinessCalendar(org.settings.business_calendar);
  const [rows,reps] = await Promise.all([getAttendanceSalesRows(db, orgId, isManager(member.role) ? undefined : request.user.id),listSalesReps(db,orgId)]);
  const ownerNames = new Map(reps.map(rep=>[rep.user_id,rep.display_name]));
  return { enabled: true, calendar, suggested_return_at: suggestAttendanceReturn(new Date(), calendar), rows: rows.map(row=>({...row,owner_name:row.owner_id?ownerNames.get(row.owner_id)??null:null,business_calendar:calendar})) };
 });
 app.post<{ Params: { opportunityId: string } }>('/opportunities/:opportunityId/sales-attendance-action', async (request, reply) => {
  const parsed = actionSchema.safeParse(request.body);
  if (!parsed.success) return reply.status(400).send({ error: 'Ação ou data inválida' });
  const db = getAdminClient(); const o = await getOpportunityById(db, request.params.opportunityId);
  const member = request.user.memberships.find(m => m.organization_id === o.organization_id);
  if (!member || !isManager(member.role) && o.owner_id !== request.user.id) return reply.status(403).send({ error: 'Este lead pertence a outro vendedor' });
  const org = await getOrganizationById(db, o.organization_id);
  if (org.settings.sales_attendance_pilot_enabled !== true) return reply.status(404).send({ error: 'Nova fila de atendimento desligada' });
  if (o.status !== 'open' || parsed.data.action!=='schedule' && !isValidStage(o.operation,parsed.data.action)) return reply.status(400).send({ error: 'Ação inválida para este funil ou negócio encerrado' });
  const calendar = resolveBusinessCalendar(org.settings.business_calendar);
  const returnAt = parsed.data.return_at ?? suggestAttendanceReturn(new Date(), calendar);
  if (Date.parse(returnAt) <= Date.now() || !isBusinessOpen(new Date(returnAt), calendar)) return reply.status(400).send({ error: 'Escolha um horário futuro dentro do expediente' });
  try {
   return await recordAttendanceSalesAction(db, { organizationId: o.organization_id, opportunityId: o.id, actorId: request.user.id, requestId: parsed.data.request_id, action: parsed.data.action, returnAt });
  } catch (err) { return reply.status(409).send({ error: (err as Error).message }); }
 });
}
