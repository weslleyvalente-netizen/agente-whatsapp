import Fastify from 'fastify';
import { beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ org: vi.fn(), opportunity: vi.fn(), rows: vi.fn(), record: vi.fn(), complete:vi.fn(), receipt:vi.fn(), reps: vi.fn(), role: 'agent' }));
vi.mock('@aula-agente/database', () => ({ getAdminClient: () => ({}), getOrganizationById: m.org, getOpportunityById: m.opportunity, getAttendanceSalesRows: m.rows, recordAttendanceSalesAction: m.record, completeSalesAttendance:m.complete,getSalesAttendanceCompletionReceipt:m.receipt,listSalesReps: m.reps }));
import routes from './sales-attendance.js';
const id = '11111111-1111-4111-8111-111111111111';
beforeEach(() => { vi.clearAllMocks(); m.role = 'agent'; m.org.mockResolvedValue({ settings: { sales_attendance_pilot_enabled: true } }); m.opportunity.mockResolvedValue({ id, organization_id: 'org', owner_id: 'user', operation: 'contemplated_letter', status: 'open' }); m.rows.mockResolvedValue([]); m.record.mockResolvedValue({ id, stage: 'proposal_sent' }); });
beforeEach(()=>{m.reps.mockResolvedValue([]);m.receipt.mockResolvedValue(null)});
it('conclusão exige resultado e retorno e aceita espera sem mudar etapa',async()=>{
 const url=`/opportunities/${id}/sales-attendance-completion`;
 for(const body of [{request_id:id},{request_id:id,result:'waiting_customer'},{request_id:id,result:'schedule',return_at:'2099-11-30T11:00:00Z'}])expect((await call('POST',url,body)).statusCode).toBe(400);
 m.complete.mockResolvedValue({id,stage:'qualification'});
 const response=await call('POST',url,{request_id:id,result:'waiting_customer',return_at:'2099-11-30T11:00:00Z'});
 expect(response.statusCode).toBe(200);expect(response.json().stage).toBe('qualification');
 expect(m.complete).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({result:'waiting_customer',actorId:'user'}));
});
async function call(method: 'GET' | 'POST', url: string, payload?: any) {
 const app = Fastify(); app.addHook('preHandler', async (req: any) => { req.user = { id: 'user', memberships: [{ organization_id: 'org', role: m.role }] }; });
 await app.register(routes); const result = await app.inject({ method, url, payload }); await app.close(); return result;
}
const send = (payload: any = { request_id: id, action: 'proposal_sent', return_at: '2099-11-30T11:00:00.000Z' }) => call('POST', `/opportunities/${id}/sales-attendance-action`, payload);
it('leitura identifica o responsável pelo dono do negócio, inclusive fora do rodízio', async () => {
 m.reps.mockResolvedValue([{user_id:'u1',display_name:'Márcio'},{user_id:'u2',display_name:'Marina',availability:'out'}]);
 m.rows.mockResolvedValue([{id:'a',owner_id:'u1'},{id:'b',owner_id:'u2'},{id:'c',owner_id:null},{id:'d',owner_id:'unknown'}]);
 const response=await call('GET','/organizations/org/sales-attendance');
 expect(response.statusCode).toBe(200);
 expect(response.json().rows.map((r:any)=>r.owner_name)).toEqual(['Márcio','Marina',null,null]);
});
it('ação válida retorna etapa; omissão do retorno recebe sugestão do servidor', async () => {
 expect((await send()).json()).toMatchObject({ stage: 'proposal_sent' });
 expect((await send({ request_id: id, action: 'compatible_letter_search' })).statusCode).toBe(200);
});
it('recusa outro vendedor mesmo sem flag de isolamento e outra organização', async () => {
 m.opportunity.mockResolvedValue({ organization_id: 'org', owner_id: 'other' }); expect((await send()).statusCode).toBe(403);
 m.opportunity.mockResolvedValue({ organization_id: 'other', owner_id: 'user' }); expect((await send()).statusCode).toBe(403);
 expect(m.record).not.toHaveBeenCalled();
});
it('gestor pode agir; flag desligada bloqueia escrita e leitura não consulta carteira', async () => {
 m.role = 'admin'; m.opportunity.mockResolvedValue({ organization_id: 'org', owner_id: 'other', operation: 'contemplated_letter', status: 'open' }); expect((await send()).statusCode).toBe(200);
 m.org.mockResolvedValue({ settings: {} }); expect((await send()).statusCode).toBe(404);
 expect((await call('GET', '/organizations/org/sales-attendance')).json()).toEqual({ enabled: false, rows: [] }); expect(m.rows).not.toHaveBeenCalled();
});
it('valida chave, ação, prazo passado e horário fora do calendário', async () => {
 for (const payload of [{ request_id: 'bad', action: 'proposal_sent' }, { request_id: id, action: 'won' }, { request_id: id, action: 'proposal_sent', return_at: '2020-01-01T11:00:00Z' }, { request_id: id, action: 'proposal_sent', return_at: '2099-11-30T03:00:00Z' }]) expect((await send(payload)).statusCode).toBe(400);
 expect(m.record).not.toHaveBeenCalled();
});
it('recusa outra modalidade/negócio fechado e devolve conflito sem sucesso falso', async () => {
 m.opportunity.mockResolvedValue({ organization_id: 'org', owner_id: 'user', operation: 'vehicle_sale', status: 'open' }); expect((await send({request_id:id,action:'analysis_transfer'})).statusCode).toBe(400);
 m.opportunity.mockResolvedValue({ organization_id: 'org', owner_id: 'user', operation: 'contemplated_letter', status: 'won' }); expect((await send()).statusCode).toBe(400);
 m.opportunity.mockResolvedValue({ organization_id: 'org', owner_id: 'user', operation: 'contemplated_letter', status: 'open' }); m.record.mockRejectedValue(new Error('Conflito')); expect((await send()).statusCode).toBe(409);
});
it('leitura de vendedor envia filtro de dono; gestor tem visão completa', async () => {
 expect((await call('GET', '/organizations/org/sales-attendance')).json()).toMatchObject({ enabled: true, rows: [] }); expect(m.rows.mock.calls[0][2]).toBe('user');
 m.role = 'owner'; await call('GET', '/organizations/org/sales-attendance'); expect(m.rows.mock.calls[1][2]).toBeUndefined();
});

it('retry tardio de conclusão salva não exige novo prazo nem negócio aberto',async()=>{
 m.opportunity.mockResolvedValue({id,organization_id:'org',owner_id:'user',status:'won'});
 m.receipt.mockResolvedValue({actor_id:'user',completion_result:'waiting_customer',return_at:'2020-01-01T11:00:00Z'});
 const body={request_id:id,result:'waiting_customer',return_at:'2020-01-01T11:00:00Z'};
 expect((await call('POST',`/opportunities/${id}/sales-attendance-completion`,body)).statusCode).toBe(200);
 expect(m.complete).not.toHaveBeenCalled();
 expect((await call('POST',`/opportunities/${id}/sales-attendance-completion`,{...body,result:'continue_later'})).statusCode).toBe(409);
});
