create or replace function public.accept_conversation_financing(p_id uuid) returns uuid language plpgsql security invoker set search_path='' as $$
declare f public.conversation_financing; s public.manual_financing_settings; answer public.messages; prompt public.messages; result uuid;
begin
 select * into strict f from public.conversation_financing where id=p_id for update;
 if f.case_id is not null or f.cancelled_at is not null or f.expires_at<=now() then return f.case_id;end if;
 if not exists(select 1 from public.opportunities o join public.conversations c on c.contact_id=o.contact_id and c.organization_id=o.organization_id
 where c.id=f.conversation_id and o.id=f.opportunity_id and o.organization_id=f.organization_id and o.status='open' and o.operation='financing'
 and o.stage in ('interest_received','qualification','documentation','awaiting_simulation') and c.status in ('open','waiting')) then return null;end if;
 select * into s from public.manual_financing_settings where organization_id=f.organization_id and enabled and mode='live' and revision=f.revision;
 if not found then return null;end if;
 select * into answer from public.messages where organization_id=f.organization_id and conversation_id=f.conversation_id and role='contact' and created_at>=f.prepared_at order by created_at desc,id desc limit 1;
 if answer.evolution_message_id is null then return null;end if;
 if f.question like 'Posso enviar sua ficha pela CredPro aos bancos parceiros para uma análise de crédito do financiamento de %?' then
  -- Whole reply only. Documents, questions, negations and conditional answers never count.
  if lower(trim(answer.content)) !~ '^(sim|pode|pode sim|pode enviar|pode mandar|sim,? pode enviar|sim,? pode mandar|pode consultar|pode enviar minha ficha|autorizo)[.!]?$' then return null;end if;
 elsif lower(trim(answer.content)) not in ('autorizo','autorizo.','autorizo!') then return null;
 end if;
 select * into prompt from public.messages where organization_id=f.organization_id and conversation_id=f.conversation_id and role in ('agent','contact','human_agent')
 and created_at>=f.prepared_at and (created_at,id)<(answer.created_at,answer.id) order by created_at desc,id desc limit 1;
 if prompt.id is null or prompt.role<>'agent' or prompt.evolution_message_id is null or prompt.metadata ? 'send_failed_at'
 or trim(prompt.content)<>f.question then return null;end if;
 insert into public.manual_financing_cases(organization_id,ai_origin,idempotency_key,fingerprint,config_revision,account_hash,mode,application_encrypted,credentials_encrypted,banks,consent_expires_at)
 values(f.organization_id,true,f.id,f.fingerprint,s.revision,s.account_hash,'live',f.application_encrypted,s.credentials_encrypted,f.banks,f.expires_at) returning id into result;
 update public.conversation_financing set prompt_id=prompt.id,accept_id=answer.id,case_id=result where id=f.id;
 return result;
end$$;
