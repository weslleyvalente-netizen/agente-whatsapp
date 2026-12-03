import Fastify from 'fastify';
import {describe,it,expect,vi,beforeEach} from 'vitest';
const org='00000000-0000-0000-0000-000000000001',tid='00000000-0000-0000-0000-0000000000aa';
const st=vi.hoisted(()=>({
 role:'owner',table:null as any,published:[] as any[],orgSettings:{} as any,orgErr:false,
 extract:vi.fn(),create:vi.fn(),replace:vi.fn(),publish:vi.fn(),upload:vi.fn(),remove:vi.fn(),sign:vi.fn(),archive:vi.fn(),
 publishErr:null as any,all:null as any[]|null,userName:'Weslley' as string|null,
}));
vi.mock('../../middleware/auth.js',()=>({authMiddleware:async(req:any)=>{req.user={id:'u1',memberships:[{organization_id:'00000000-0000-0000-0000-000000000001',role:st.role}]};}}));
vi.mock('@aula-agente/agent-runtime',()=>({getColetaSnapshot:async()=>null,resolveConsorcioQuote:async()=>({})}));
vi.mock('../../services/liberacred-import.service.js',()=>({NO_ANTHROPIC_AGENT_ERROR:'Nenhum agente Anthropic ativo para ler o PDF',extractLiberaCredFromPdf:(...a:any[])=>st.extract(...a)}));
vi.mock('@aula-agente/database',()=>({
 getAdminClient:()=>({storage:{from:()=>({upload:st.upload,remove:st.remove,createSignedUrl:st.sign})},auth:{admin:{getUserById:async()=>({data:{user:st.userName?{email:'g@x.com',user_metadata:{full_name:st.userName}}:null}})}}}),
 getPriceTableSettings:async()=>({liberacred_change_alert_pct:15}),
 listLiberaCredTables:async()=>st.all??[st.table],
 getOrganizationById:async()=>{if(st.orgErr)throw new Error('x');return {settings:st.orgSettings};},
 getPublishedLiberaCredTables:async()=>st.published,
 getLiberaCredTable:async()=>st.table,
 createLiberaCredDraft:async(...a:any[])=>{st.create(...a);return {id:tid,status:'draft',...a[2]};},
 replaceLiberaCredDraft:async(...a:any[])=>{st.replace(...a);return {id:tid,status:'draft',...a[3]};},
 archiveLiberaCredTable:async(...a:any[])=>st.archive(...a),
 publishLiberaCredTable:async(...a:any[])=>{if(st.publishErr)throw st.publishErr;st.publish(...a);return {id:tid,status:'published'};},
}));
import routes from './index.js';
const base=`/organizations/${org}/price-tables/liberacred`;
const row=(over:any={})=>({modelo:'FZ25',valor_base:1000,entrada_pct:30,valor_entrada:300,parcelas:{'12':100,'18':70},...over});
const draft=(over:any={})=>({id:tid,programa:'Libera Cred 12x/18x',status:'draft',vigente_em:'2026-01-08',conditions_text:'x',source_pdf_path:null,extraction_flags:[],acknowledged_flags:[],rows:[row()],...over});
async function call(method:any,path:string,payload?:any,headers?:any){const app=Fastify();await app.register(routes);try{return await app.inject({method,url:base+path,...(payload!==undefined?{payload}:{}),...(headers?{headers}:{})});}finally{await app.close();}}
function multipart(type:string,content:string|Buffer,filename='t.pdf',field='file'){const b='XBOUNDARY';const body=Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`),Buffer.from(content),Buffer.from(`\r\n--${b}--\r\n`)]);return {payload:body,headers:{'content-type':`multipart/form-data; boundary=${b}`}};}
async function upload(type:string,content:string|Buffer){const m=multipart(type,content);return call('POST','/import',m.payload,m.headers);}
const upd=(over:any={})=>({programa:'Libera Cred 12x/18x',vigente_em:'2026-01-08',conditions_text:'x',rows:[row()],acknowledged_flags:[],...over});

describe('liberacred rotas',()=>{
 beforeEach(()=>{st.role='owner';st.table=draft();st.published=[];st.publishErr=null;st.all=null;st.userName='Weslley';st.orgSettings={};st.orgErr=false;Object.values(st).forEach((v:any)=>v?.mockReset?.());
  st.upload.mockResolvedValue({error:null});st.remove.mockResolvedValue({error:null});st.sign.mockResolvedValue({data:{signedUrl:'https://s/x'},error:null});
  st.extract.mockResolvedValue({extraction:{programa:'Libera Cred 12x/18x',vigente_em:'2026-01-08',conditions_text:'r',rows:[row()]},flags:[]});});
 it('403 para não-gestor',async()=>{st.role='member';expect((await call('GET','')).statusCode).toBe(403);});
 it('GET lista',async()=>{const r=await call('GET','');expect(r.statusCode).toBe(200);expect(r.json().tables).toHaveLength(1);expect(r.json().max_age_days).toBe(30);});
 it('GET devolve o limite de validade configurado; erro ao ler = padrão 30',async()=>{
  st.orgSettings={libera_cred_table_max_age_days:45};expect((await call('GET','')).json().max_age_days).toBe(45);
  st.orgErr=true;expect((await call('GET','')).json().max_age_days).toBe(30);
 });
 it('upload de text/plain → 400',async()=>{const r=await upload('text/plain','oi');expect(r.statusCode).toBe(400);expect(r.json().error).toBe('Envie um arquivo PDF');expect(st.upload).not.toHaveBeenCalled();});
 it('upload acima de 20 MB → 413',async()=>{const r=await upload('application/pdf',Buffer.concat([Buffer.from('%PDF-1.4'),Buffer.alloc(21*1024*1024)]));expect(r.statusCode).toBe(413);expect(r.json().error).toBe('Arquivo maior que 20 MB');expect(st.upload).not.toHaveBeenCalled();});
 it('campo com outro nome → 400',async()=>{const m=multipart('application/pdf','%PDF-1.4 x','t.pdf','outro');const r=await call('POST','/import',m.payload,m.headers);expect(r.statusCode).toBe(400);expect(r.json().error).toBe('Envie um arquivo PDF');});
 it('upload com bytes que não são PDF → 400',async()=>{expect((await upload('application/pdf','oi')).statusCode).toBe(400);});
 it('upload de PDF → 201 com flags e caminho',async()=>{
  st.extract.mockResolvedValue({extraction:{programa:'P',vigente_em:null,conditions_text:'r',rows:[row()]},flags:[{id:'sem-vigencia',level:'erro',modelo:null,message:'m'}]});
  const r=await upload('application/pdf','%PDF-1.4 x');expect(r.statusCode).toBe(201);
  const path=st.upload.mock.calls[0][0];expect(path).toMatch(new RegExp(`^${org}/[0-9a-f-]{36}\\.pdf$`));
  expect(st.create.mock.calls[0][2]).toMatchObject({vigente_em:null,source_pdf_path:path,extraction_flags:[{id:'sem-vigencia'}]});
  expect(r.json().extraction_flags).toHaveLength(1);});
 it('sem agente Anthropic → 409 e apaga o arquivo',async()=>{st.extract.mockRejectedValue(new Error('Nenhum agente Anthropic ativo para ler o PDF'));const r=await upload('application/pdf','%PDF-1.4 x');expect(r.statusCode).toBe(409);expect(r.json().error).toBe('Nenhum agente Anthropic ativo para ler o PDF');expect(st.remove).toHaveBeenCalled();expect(st.create).not.toHaveBeenCalled();});
 it('falha da IA → 502 e apaga o arquivo',async()=>{st.extract.mockRejectedValue(new Error('boom'));const r=await upload('application/pdf','%PDF-1.4 x');expect(r.statusCode).toBe(502);expect(r.json().error).toBe('Não consegui ler o PDF; tente de novo ou crie a tabela à mão');expect(st.remove).toHaveBeenCalled();});
 it('POST /drafts cria rascunho vazio',async()=>{const r=await call('POST','/drafts',{programa:'Libera Cred 12x'});expect(r.statusCode).toBe(201);expect(st.create.mock.calls[0][2]).toMatchObject({programa:'Libera Cred 12x',rows:[],vigente_em:null});expect((await call('POST','/drafts',{})).statusCode).toBe(400);});
 it('PUT recalcula flags e salva',async()=>{const r=await call('PUT','/drafts/'+tid,upd({rows:[row({valor_entrada:999})]}));expect(r.statusCode).toBe(200);expect(st.replace.mock.calls[0][3].extraction_flags.map((f:any)=>f.id)).toContain('entrada:FZ25:30');});
 it('PUT inválido → 400; tabela inexistente → 404; publicada → 409',async()=>{expect((await call('PUT','/drafts/'+tid,{...upd(),rows:[]})).statusCode).toBe(400);st.table=null;expect((await call('PUT','/drafts/'+tid,upd())).statusCode).toBe(404);st.table=draft({status:'published'});expect((await call('PUT','/drafts/'+tid,upd())).statusCode).toBe(409);});
 it('publicar com alerta não reconhecido → 409; reconhecido → 200',async()=>{
  st.published=[{id:'p',programa:'Libera Cred 12x/18x',status:'published',vigente_em:'2025-01-01',rows:[row({parcelas:{'12':50,'18':40}})]}];
  const r=await call('POST','/drafts/'+tid+'/publish');expect(r.statusCode).toBe(409);expect(r.json().error).toBe('Há alertas sem confirmação');expect(r.json().flags.length).toBeGreaterThan(0);expect(st.publish).not.toHaveBeenCalled();
  st.table=draft({acknowledged_flags:['variacao:FZ25:30:12','variacao:FZ25:30:18']});
  expect((await call('POST','/drafts/'+tid+'/publish')).statusCode).toBe(200);expect(st.publish).toHaveBeenCalled();});
 it('publicar com erro, mesmo reconhecido → 409',async()=>{st.table=draft({rows:[row({valor_entrada:999})],acknowledged_flags:['entrada:FZ25:30']});const r=await call('POST','/drafts/'+tid+'/publish');expect(r.statusCode).toBe(409);expect(st.publish).not.toHaveBeenCalled();});
 it('erro do banco ao publicar vira 409 com a mensagem',async()=>{st.publishErr={code:'P0001',message:'Tabela sem linhas não pode ser publicada'};const r=await call('POST','/drafts/'+tid+'/publish');expect(r.statusCode).toBe(409);expect(r.json().error).toBe('Tabela sem linhas não pode ser publicada');});
 it('publicar sem motivo de confirmação: grava confirmação nula',async()=>{
  st.table=draft({vigente_em:'2026-11-20',created_at:'2026-12-03T14:00:00Z'});
  expect((await call('POST','/drafts/'+tid+'/publish')).statusCode).toBe(200);
  expect(st.publish.mock.calls[0][4]).toBeNull();
 });
 it('vigência com mais de 30 dias: sem confirmação → 409 com as datas; com confirmação → publica e grava quem, quando e o quê',async()=>{
  st.table=draft({vigente_em:'2026-09-23',created_at:'2026-12-03T14:00:00Z'});
  const r=await call('POST','/drafts/'+tid+'/publish');
  expect(r.statusCode).toBe(409);
  expect(r.json().error).toBe('Confirme que esta ainda é a tabela oficial do banco antes de publicar.');
  expect(r.json().validade).toMatchObject({vigente_em:'2026-09-23',enviada_em:'2026-12-03',vale_ate:'2027-01-02',motivos:[{id:'vigencia-antiga'}]});
  expect(st.publish).not.toHaveBeenCalled();
  expect((await call('POST','/drafts/'+tid+'/publish',{confirmar_validade:false})).statusCode).toBe(409);
  const ok=await call('POST','/drafts/'+tid+'/publish',{confirmar_validade:true});
  expect(ok.statusCode).toBe(200);
  const [,o,t,u,conf]=st.publish.mock.calls[0];
  expect([o,t,u]).toEqual([org,tid,'u1']);
  expect(conf).toMatchObject({vigente_em:'2026-09-23',enviada_em:'2026-12-03',vale_ate:'2027-01-02',confirmado_por_nome:'Weslley',motivos:[{id:'vigencia-antiga'}]});
 });
 it('reenvio da mesma vigência (tabela já publicada ou arquivada) exige confirmação',async()=>{
  st.table=draft({vigente_em:'2026-11-20',created_at:'2026-12-03T14:00:00Z'});
  st.all=[st.table,{id:'velha',programa:'Libera Cred 12x/18x',status:'archived',vigente_em:'2026-11-20',created_at:'2026-11-21T13:00:00Z',rows:[]}];
  const r=await call('POST','/drafts/'+tid+'/publish');
  expect(r.statusCode).toBe(409);expect(r.json().validade.motivos.map((m:any)=>m.id)).toEqual(['reenvio']);
  expect((await call('POST','/drafts/'+tid+'/publish',{confirmar_validade:true})).statusCode).toBe(200);
  expect(st.publish.mock.calls[0][4].motivos[0].id).toBe('reenvio');
 });
 it('nome de quem confirmou cai no rótulo genérico se o usuário não for encontrado; corpo inválido → 400',async()=>{
  st.userName=null;st.table=draft({vigente_em:'2026-09-23',created_at:'2026-12-03T14:00:00Z'});
  expect((await call('POST','/drafts/'+tid+'/publish',{confirmar_validade:true})).statusCode).toBe(200);
  expect(st.publish.mock.calls[0][4].confirmado_por_nome).toBe('Gestor');
  expect((await call('POST','/drafts/'+tid+'/publish',{confirmar_validade:'sim'})).statusCode).toBe(400);
 });
 it('publicar tabela inexistente → 404',async()=>{st.table=null;expect((await call('POST','/drafts/'+tid+'/publish')).statusCode).toBe(404);});
 it('arquivar a publicada → 200 com status archived',async()=>{st.table=draft({status:'published'});st.archive.mockResolvedValue({...draft(),status:'archived'});const r=await call('POST','/'+tid+'/archive');expect(r.statusCode).toBe(200);expect(r.json().status).toBe('archived');expect(st.archive).toHaveBeenCalledWith(expect.anything(),org,tid);});
 it('arquivar inexistente ou de outra organização → 404; id inválido → 404',async()=>{st.table=null;expect((await call('POST','/'+tid+'/archive')).statusCode).toBe(404);expect((await call('POST','/nao-e-uuid/archive')).statusCode).toBe(404);expect(st.archive).not.toHaveBeenCalled();});
 it('arquivar rascunho ou já arquivada → 409',async()=>{st.table=draft();const r=await call('POST','/'+tid+'/archive');expect(r.statusCode).toBe(409);expect(r.json().error).toBe('Só tabelas vigentes podem ser arquivadas');st.table=draft({status:'archived'});expect((await call('POST','/'+tid+'/archive')).statusCode).toBe(409);expect(st.archive).not.toHaveBeenCalled();});
 it('arquivar quando outra ação mudou o status no meio → 409',async()=>{st.table=draft({status:'published'});st.archive.mockResolvedValue(null);expect((await call('POST','/'+tid+'/archive')).statusCode).toBe(409);});
 it('arquivar como não-gestor → 403',async()=>{st.role='member';st.table=draft({status:'published'});expect((await call('POST','/'+tid+'/archive')).statusCode).toBe(403);expect(st.archive).not.toHaveBeenCalled();});
 it('GET pdf: URL de 600s; sem PDF → 404',async()=>{st.table=draft({source_pdf_path:org+'/a.pdf'});const r=await call('GET','/'+tid+'/pdf');expect(r.statusCode).toBe(200);expect(r.json()).toEqual({url:'https://s/x'});expect(st.sign).toHaveBeenCalledWith(org+'/a.pdf',600);st.table=draft();expect((await call('GET','/'+tid+'/pdf')).statusCode).toBe(404);});
});
