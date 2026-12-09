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
 if answer.content is null or answer.evolution_message_id is null then return null;end if;
 if f.question like 'Posso enviar sua ficha aos bancos parceiros para análise de crédito da compra de %?' or f.question like 'Posso enviar sua ficha pela CredPro aos bancos parceiros para uma análise de crédito do financiamento de %?' then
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


-- The service has matched the exact requested CPF/date against the encrypted
-- application. Only message IDs cross this boundary. Recheck the whole exchange
-- under the case lock so changes in the meantime cannot authorize a dispatch.
create function public.accept_financing_intake(p_org uuid,p_conversation uuid,p_opportunity uuid,p_fingerprint text,
 p_prompt uuid,p_replies uuid[],p_suffix text) returns uuid language plpgsql security invoker set search_path='' as $$
declare f public.conversation_financing; s public.manual_financing_settings; prompt public.messages; answer public.messages;
 actual uuid[]; result uuid;
begin
 select * into f from public.conversation_financing where organization_id=p_org and conversation_id=p_conversation
 and opportunity_id=p_opportunity and fingerprint=p_fingerprint for update;
 if not found or f.cancelled_at is not null or f.expires_at<=now() then return null;end if;
 if f.case_id is not null then return f.case_id;end if;
 if coalesce(cardinality(p_replies),0) not between 1 and 4 or p_suffix is null or p_suffix not in (
 'Se estiver de acordo, me envie seu CPF e sua data de nascimento.',
 'Se estiver de acordo, me envie seu CPF.',
 'Se estiver de acordo, me envie sua data de nascimento.') then return null;end if;
 select * into s from public.manual_financing_settings where organization_id=p_org and revision=f.revision and mode='live' and enabled;
 if not found then return null;end if;
 select m.* into prompt from public.messages m join public.opportunities o on o.id=p_opportunity
 join public.conversations c on c.id=p_conversation and c.organization_id=o.organization_id and c.contact_id=o.contact_id
 where m.id=p_prompt and m.organization_id=p_org and m.conversation_id=p_conversation and o.organization_id=p_org
 and not c.is_human_takeover and c.status in ('open','waiting') and o.status='open' and o.operation='financing'
 and o.stage in ('interest_received','qualification','documentation','awaiting_simulation')
 and m.created_at>=greatest(now()-interval '24 hours',o.created_at) and m.role='agent'
 and m.evolution_message_id is not null and not coalesce(m.metadata ? 'send_failed_at',false)
 and trim(m.content)=f.question||' '||p_suffix;
 if not found then return null;end if;
 select array_agg(m.id order by m.created_at,m.id) into actual from public.messages m
 where m.organization_id=p_org and m.conversation_id=p_conversation and m.role in ('agent','human_agent','contact')
 and (m.created_at,m.id)>(prompt.created_at,prompt.id);
 if actual is distinct from p_replies or exists(select 1 from public.messages m where m.id=any(actual)
 and (m.role<>'contact' or m.evolution_message_id is null or coalesce(m.media_type::text,'text')<>'text')) then return null;end if;
 select * into strict answer from public.messages where id=p_replies[cardinality(p_replies)];
 if exists(select 1 from public.conversation_financing where accept_id=answer.id or prompt_id=prompt.id) then return null;end if;
 insert into public.manual_financing_cases(organization_id,ai_origin,idempotency_key,fingerprint,config_revision,account_hash,mode,application_encrypted,credentials_encrypted,banks,consent_expires_at)
 values(f.organization_id,true,f.id,f.fingerprint,s.revision,s.account_hash,'live',f.application_encrypted,s.credentials_encrypted,f.banks,f.expires_at) returning id into result;
 update public.conversation_financing set prompt_id=prompt.id,accept_id=answer.id,case_id=result where id=f.id;
 return result;
end$$;
revoke all on function public.accept_financing_intake(uuid,uuid,uuid,text,uuid,uuid[],text) from public,anon,authenticated;
grant execute on function public.accept_financing_intake(uuid,uuid,uuid,text,uuid,uuid[],text) to service_role;
