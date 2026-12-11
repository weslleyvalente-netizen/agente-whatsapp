'use client';
import {useState} from 'react';
import {apiFetch} from '@/lib/api';
import {Button} from '@/components/ui/button';

export type MonthEndInfo={due:string|null;authorized:boolean};
export function MonthEndAction({info,path,onSaved}:{info?:MonthEndInfo|null;path:string;onSaved:()=>Promise<void>}){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 if(!info?.due)return null;
 const date=info.due.split('-').reverse().join('/');
 if(info.authorized)return <p>Reconsulta de fechamento programada para {date}.</p>;
 return <div className="space-y-2 rounded-md border p-3">
  <p>O cliente autorizou uma única nova análise em {date}, nos mesmos bancos e com os dados desta ficha?</p>
  <Button variant="outline" disabled={busy} onClick={async()=>{
   setBusy(true);
   try{await apiFetch(path+'/month-end',{method:'POST',body:JSON.stringify({authorized:true,due:info.due})});await onSaved();}
   catch(error){setMessage(error instanceof Error?error.message:'Falha ao agendar a reconsulta.');}
   finally{setBusy(false);}
  }}>Sim, agendar reconsulta</Button>
  {message&&<p role="status">{message}</p>}
 </div>;
}

type Candidate={id:string;name:string;vehicle:string;banks:string[];info:MonthEndInfo|null;origin:string};
export function MonthEndList({base}:{base:string}){
 const [rows,setRows]=useState<Candidate[]|null>(null),[after,setAfter]=useState<string|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function load(cursor:string|null=null){
  setBusy(true);setError('');
  try{
   const result=await apiFetch(base+'/month-end'+(cursor?'?after='+encodeURIComponent(cursor):''));
   setRows(previous=>cursor?[...(previous??[]),...result.items]:result.items);setAfter(result.after);
  }catch{setError('Falha ao carregar fichas do fechamento.');}
  finally{setBusy(false);}
 }
 return <section className="space-y-3">
  <Button variant="outline" disabled={busy} onClick={()=>void load()}>Consultar recusas para o fechamento</Button>
  {error&&<p role="alert">{error}</p>}
  {rows?.length===0&&<p>Nenhuma ficha com recusa de todos os bancos para revisar.</p>}
  {rows?.map(row=><article key={row.id} className="space-y-2 rounded-md border p-3">
   <strong>{row.name} · {row.vehicle}</strong><p>{row.origin} · {row.banks.join(', ')}</p>
   {row.info?<MonthEndAction info={row.info} path={base+'/cases/'+row.id} onSaved={()=>load()}/>:<p>Sem data disponível nas regras de reconsulta dos bancos.</p>}
  </article>)}
  {after&&<Button variant="outline" disabled={busy} onClick={()=>void load(after)}>Carregar mais fichas</Button>}
 </section>;
}
