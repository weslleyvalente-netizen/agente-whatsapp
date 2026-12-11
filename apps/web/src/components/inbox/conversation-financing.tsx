'use client';
import {useEffect,useState} from 'react';
import {apiFetch} from '@/lib/api';

import {MonthEndAction,type MonthEndInfo} from '../manual-financing/month-end';
type Row={requery?:MonthEndInfo|null;model:string;down:number;state:string;banks:string[];results:Array<{bank:string;status:string;offers:Array<{downPayment:number;installments:number;installmentAmount:number}>}>};
const money=(n:number)=>n.toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const label:Record<string,string>={pending:'Aguardando',error:'Conferir com o banco',simulation:'Simulação sem decisão',rejected:'Recusado',preapproved:'Pré-aprovado'};
const states:Record<string,string>={awaiting_consent:'Aguardando autorização',prepared:'Aguardando envio',processing:'Em análise',completed:'Análise concluída',creation_unknown:'Envio sem confirmação. Confira o histórico da CredPro.',failed:'Envio interrompido. Confira o acesso e o saldo.',cancelled:'Consulta encerrada',submitting:'Confirmando envio'};
export function ConversationFinancing({organizationId,conversationId}:{organizationId:string;conversationId:string}){
 const path=`/organizations/${organizationId}/manual-financing/conversations/${conversationId}`;
 const [entry,setEntry]=useState<{path:string;row:Row}|null>(null);
 const [cancelError,setCancelError]=useState(false);
 const [error,setError]=useState(false);
 useEffect(()=>{
  let active=true;
  async function load(){
   try{
    const data=await apiFetch(path);
    if(active){setEntry(data.summary?{path,row:data.summary}:null);setError(false);}
   }catch{if(active){setEntry(null);setError(true);}}
  }
  void load();const interval=setInterval(load,15_000);
  return ()=>{active=false;clearInterval(interval);};
 },[path]);
 if(error)return <p className="text-sm text-muted-foreground">Resumo de financiamento indisponível.</p>;
 if(entry?.path!==path)return null;
 const row=entry.row;
 return <section className="max-h-[35vh] shrink-0 space-y-2 overflow-y-auto rounded-md border p-3 text-sm" aria-label="Financiamento interno">
  <h3 className="font-semibold">Financiamento · resumo interno</h3>
  <p>{row.model} · entrada proposta {money(row.down)}</p>
  <p>{states[row.state]||'Aguardando'}</p>
  {row.banks.map(bank=>{const result=row.results.find(r=>r.bank===bank);return <div key={bank}>
   <strong>{bank}</strong> · {label[result?.status??'pending']}
   {result?.offers.map((o,i)=><p key={i}>Entrada {money(o.downPayment)} + {o.installments}x de {money(o.installmentAmount)}</p>)}
  </div>;})}
  {row.state==='completed'&&row.banks.every(b=>row.results.some(r=>r.bank===b&&r.status==='rejected'))&&<p>Confira com o banco se uma entrada maior permite outra proposta.</p>}
  <MonthEndAction info={row.requery} path={path} onSaved={async()=>{const data=await apiFetch(path);setEntry(data.summary?{path,row:data.summary}:null);}}/>
  <button type="button"  className="underline" onClick={async()=>{
   try{await apiFetch(path+'/cancel',{method:'POST'});setEntry(null);setCancelError(false);}
   catch{setCancelError(true);}
  }}>Revogar autorização e encerrar ficha</button>
  {cancelError&&<p role="alert">Não foi possível encerrar. Atualize e tente novamente.</p>}
 </section>;
}
