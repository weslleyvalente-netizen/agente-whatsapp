import Fastify from 'fastify';
import {describe,it,expect,vi,beforeEach} from 'vitest';
const org='00000000-0000-0000-0000-000000000001',ruleId='00000000-0000-0000-0000-000000000002';
const st=vi.hoisted(()=>({role:'member',snapshot:null as any,rules:[] as any[],settings:{consorcio_prazos:{Motocicletas:[36]},consorcio_max_age_hours:36,reduced_quota_notice:'Até {credito_ate_contemplacao}; cheio {credito_cheio}.',liberacred_change_alert_pct:5},insert:vi.fn(),update:vi.fn(),del:vi.fn(),upsert:vi.fn(),resolve:vi.fn(),dbError:null as any}));
vi.mock('../../middleware/auth.js',()=>({authMiddleware:async(req:any)=>{req.user={id:'u1',memberships:[{organization_id:'00000000-0000-0000-0000-000000000001',role:st.role}]};}}));
vi.mock('@aula-agente/agent-runtime',()=>({getColetaSnapshot:async()=>st.snapshot,resolveConsorcioQuote:async(...a:any[])=>{st.resolve(...a);return {status:'ok',bem:'TITAN'};}}));
vi.mock('@aula-agente/database',()=>({
 getAdminClient:()=>({}),
 listConsorcioRules:async()=>st.rules,
 getPriceTableSettings:async()=>st.settings,
 listUnmatchedConsorcioQueries:async()=>[{text:'x',count:1,last_seen_at:'2026-12-01'}],
 insertConsorcioRule:async(...a:any[])=>{if(st.dbError)throw st.dbError;st.insert(...a);return {id:ruleId,...a[2]};},
 updateConsorcioRule:async(...a:any[])=>{if(st.dbError)throw st.dbError;st.update(...a);return {id:ruleId,...a[3]};},
 deleteConsorcioRule:async(...a:any[])=>{st.del(...a);},
 upsertPriceTableSettings:async(...a:any[])=>{st.upsert(...a);return a[2];},
}));
import routes from './index.js';
const base=`/organizations/${org}/price-tables`;
const snap=(over:any={})=>({coletadoEm:'2026-12-03T10:00:00Z',lastSuccessAt:new Date().toISOString(),rows:[
 {produto:'Motocicletas',bem:'CG 160 TITAN',valor_credito:20000},
 {produto:'Motocicletas',bem:'CG 160 TITAN',valor_credito:20000},
 {produto:'Motocicletas',bem:'XRE 300 TOP',valor_credito:30000}],...over});
const rule={label:'Titan',aliases:['titan 160'],site_bem:'CG 160 TITAN',produto:'Motocicletas',observacao:null,ativo:true};
async function call(method:any,path:string,payload?:any){const app=Fastify();await app.register(routes);try{return await app.inject({method,url:base+path,...(payload?{payload}:{})});}finally{await app.close();}}
describe('price-tables consorcio',()=>{
 beforeEach(()=>{st.role='owner';st.snapshot=snap();st.rules=[{id:ruleId,...rule,site_bem:'SUMIU'}];st.dbError=null;Object.values(st).forEach((v:any)=>v?.mockClear?.());});
 it('403 para não-gestor',async()=>{st.role='member';const r=await call('GET','/consorcio');expect(r.statusCode).toBe(403);expect(r.json()).toEqual({error:'Acesso restrito.'});});
 it('GET mostra bem_no_site, bens distintos e coleta',async()=>{const r=await call('GET','/consorcio');expect(r.statusCode).toBe(200);const b=r.json();expect(b.rules[0].bem_no_site).toBe(false);expect(b.bens).toEqual([{produto:'Motocicletas',bem:'CG 160 TITAN',valor_credito:20000,top:false},{produto:'Motocicletas',bem:'XRE 300 TOP',valor_credito:30000,top:true}]);expect(b.coleta.stale).toBe(false);expect(b.unmatched).toHaveLength(1);});
 it('GET com snapshot nulo devolve coleta null',async()=>{st.snapshot=null;const r=await call('GET','/consorcio');expect(r.json().coleta).toBeNull();expect(r.json().bens).toEqual([]);});
 it('POST rule com bem fora do site → 400',async()=>{const r=await call('POST','/consorcio/rules',{...rule,site_bem:'NAO EXISTE'});expect(r.statusCode).toBe(400);expect(r.json().error).toBe('Bem não encontrado no site de grupos');expect(st.insert).not.toHaveBeenCalled();});
 it('POST rule válido → 201; snapshot nulo → 503; duplicado → 409',async()=>{expect((await call('POST','/consorcio/rules',rule)).statusCode).toBe(201);st.dbError={code:'23505'};expect((await call('POST','/consorcio/rules',rule)).statusCode).toBe(409);st.dbError=null;st.snapshot=null;const r=await call('POST','/consorcio/rules',rule);expect(r.statusCode).toBe(503);expect(r.json().error).toBe('Site de grupos indisponível; tente de novo em instantes');});
 it('PATCH: ok, 404 e 409',async()=>{expect((await call('PATCH','/consorcio/rules/'+ruleId,rule)).statusCode).toBe(200);st.dbError={code:'PGRST116'};const r=await call('PATCH','/consorcio/rules/'+ruleId,rule);expect(r.statusCode).toBe(404);expect(r.json().error).toBe('Regra não encontrada');st.dbError={code:'23505'};expect((await call('PATCH','/consorcio/rules/'+ruleId,rule)).statusCode).toBe(409);});
 it('PATCH ativo=false com o site fora do ar (snapshot nulo) → 200, sem validar o bem',async()=>{st.snapshot=null;const r=await call('PATCH','/consorcio/rules/'+ruleId,{...rule,site_bem:'SUMIU',ativo:false});expect(r.statusCode).toBe(200);expect(st.update).toHaveBeenCalled();});
 it('PATCH sem mudar o bem (só apelidos) com o site fora do ar → 200; bem novo com o site fora → 503',async()=>{st.snapshot=null;const r=await call('PATCH','/consorcio/rules/'+ruleId,{...rule,site_bem:'SUMIU',aliases:['outro']});expect(r.statusCode).toBe(200);const r2=await call('PATCH','/consorcio/rules/'+ruleId,{...rule,site_bem:'OUTRO BEM'});expect(r2.statusCode).toBe(503);});
 it('PATCH sem mudar o bem não exige o bem no site; mudar para bem fora do site → 400',async()=>{const r=await call('PATCH','/consorcio/rules/'+ruleId,{...rule,site_bem:'SUMIU'});expect(r.statusCode).toBe(200);const r2=await call('PATCH','/consorcio/rules/'+ruleId,{...rule,site_bem:'NAO EXISTE'});expect(r2.statusCode).toBe(400);});
 it('PATCH de regra inexistente → 404',async()=>{st.rules=[];const r=await call('PATCH','/consorcio/rules/'+ruleId,rule);expect(r.statusCode).toBe(404);expect(st.update).not.toHaveBeenCalled();});
 it('DELETE → 204',async()=>{expect((await call('DELETE','/consorcio/rules/'+ruleId)).statusCode).toBe(204);expect(st.del).toHaveBeenCalled();});
 it('PUT /settings sem os marcadores do aviso → 400 com a mensagem',async()=>{const r=await call('PUT','/settings',{...st.settings,reduced_quota_notice:'Aviso sem marcador nenhum aqui.'});expect(r.statusCode).toBe(400);expect(r.json().error).toBe('O aviso precisa conter os marcadores {credito_ate_contemplacao} e {credito_cheio}.');expect(st.upsert).not.toHaveBeenCalled();});
 it('PUT /settings valida',async()=>{expect((await call('PUT','/settings',{...st.settings,consorcio_max_age_hours:0})).statusCode).toBe(400);const r=await call('PUT','/settings',st.settings);expect(r.statusCode).toBe(200);expect(r.json()).toEqual(st.settings);});
 it('preview usa recordUnmatched false e exige modelo ou crédito',async()=>{const r=await call('POST','/consorcio/preview',{modelo:'titan 160'});expect(r.statusCode).toBe(200);expect(r.json().status).toBe('ok');expect(st.resolve.mock.calls[0][3]).toMatchObject({recordUnmatched:false});expect((await call('POST','/consorcio/preview',{produto:'Motocicletas'})).statusCode).toBe(400);});
 it('JSON malformado em PUT /settings → 400 Requisição inválida',async()=>{const app=Fastify();await app.register(routes);const r=await app.inject({method:'PUT',url:base+'/settings',payload:'{bad',headers:{'content-type':'application/json'}});await app.close();expect(r.statusCode).toBe(400);expect(r.json().error).toBe('Requisição inválida');});
});
