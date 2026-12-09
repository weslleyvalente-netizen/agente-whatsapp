begin;
create table public.conversation_financing (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id),
 conversation_id uuid not null references public.conversations(id),
 opportunity_id uuid not null unique references public.opportunities(id),
 revision uuid not null, banks text[] not null check(cardinality(banks)>0),
 question text not null, application_encrypted text not null, fingerprint text not null,
 prepared_at timestamptz not null default now(), expires_at timestamptz not null default now()+interval '24 hours',
 prompt_id uuid references public.messages(id), accept_id uuid unique references public.messages(id),
 case_id uuid unique references public.manual_financing_cases(id), cancelled_at timestamptz,
 next_check_at timestamptz not null default now()
);
alter table public.conversation_financing enable row level security;
revoke all on public.conversation_financing from public,anon,authenticated;
grant all on public.conversation_financing to service_role;
create index conversation_financing_inbox on public.conversation_financing(organization_id,conversation_id);
create index conversation_financing_due on public.conversation_financing(next_check_at);
alter table public.manual_financing_cases add column ai_origin boolean not null default false;
alter table public.manual_financing_cases alter column seller_id drop not null;
alter table public.manual_financing_cases add check(ai_origin or seller_id is not null);

create function public.prepare_conversation_financing(p_org uuid,p_conversation uuid,p_opportunity uuid,p_revision uuid,p_banks text[],p_question text,p_application text,p_fingerprint text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare previous public.conversation_financing;
begin
 if not exists(select 1 from public.conversations c join public.opportunities o on o.organization_id=c.organization_id and o.contact_id=c.contact_id
 join public.conversation_qualifications q on q.organization_id=c.organization_id and q.conversation_id=c.id and q.opportunity_id=o.id
 join public.manual_financing_settings s on s.organization_id=c.organization_id
 where c.id=p_conversation and c.organization_id=p_org and o.id=p_opportunity and o.operation='financing' and o.status='open'
 and not c.is_human_takeover and c.status in ('open','waiting') and o.stage in ('interest_received','qualification','documentation','awaiting_simulation')
 and s.enabled and s.mode='live' and s.revision=p_revision and p_banks<@s.banks) then return false;end if;
 insert into public.conversation_financing(organization_id,conversation_id,opportunity_id,revision,banks,question,application_encrypted,fingerprint)
 values(p_org,p_conversation,p_opportunity,p_revision,p_banks,p_question,p_application,p_fingerprint)
 on conflict(opportunity_id) do nothing;
 select * into strict previous from public.conversation_financing where opportunity_id=p_opportunity for update;
 if previous.organization_id<>p_org or previous.conversation_id<>p_conversation or previous.case_id is not null or previous.cancelled_at is not null then return false;end if;
 if previous.fingerprint<>p_fingerprint or previous.revision<>p_revision or previous.expires_at<=now() then
  update public.conversation_financing set revision=p_revision,banks=p_banks,question=p_question,application_encrypted=p_application,
   fingerprint=p_fingerprint,prepared_at=clock_timestamp(),expires_at=now()+interval '24 hours',cancelled_at=null,next_check_at=now()
   where id=previous.id;
 end if;
 return true;
end$$;

-- One scheduler lease per item. Reclaiming a lease never grants permission for another POST.
create function public.claim_conversation_financing() returns uuid language plpgsql security invoker set search_path='' as $$
declare choice uuid;
begin
 select f.id into choice from public.conversation_financing f left join public.manual_financing_cases m on m.id=f.case_id
 where f.next_check_at<=now() and ((f.case_id is null and f.cancelled_at is null and f.expires_at>now())
 or (m.state in ('prepared','submitting','processing') and f.cancelled_at is null)
 or (m.provider_id is not null and m.provider_finished_at is null))
 order by f.next_check_at,f.id limit 1 for update of f skip locked;
 if choice is not null then update public.conversation_financing set next_check_at=now()+interval '15 seconds' where id=choice;end if;
 return choice;
end$$;

-- Only a confirmed outbound question immediately followed by the customer's explicit answer qualifies.
create function public.accept_conversation_financing(p_id uuid) returns uuid language plpgsql security invoker set search_path='' as $$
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
 if answer.evolution_message_id is null or lower(trim(answer.content)) not in ('autorizo','autorizo.','autorizo!') then return null;end if;
 select * into prompt from public.messages where organization_id=f.organization_id and conversation_id=f.conversation_id and role in ('agent','contact','human_agent')
 and created_at>=f.prepared_at and (created_at,id)<(answer.created_at,answer.id) order by created_at desc,id desc limit 1;
 if prompt.id is null or prompt.role<>'agent' or prompt.evolution_message_id is null or prompt.metadata ? 'send_failed_at'
 or trim(prompt.content)<>f.question then return null;end if;
 insert into public.manual_financing_cases(organization_id,ai_origin,idempotency_key,fingerprint,config_revision,account_hash,mode,application_encrypted,credentials_encrypted,banks,consent_expires_at)
 values(f.organization_id,true,f.id,f.fingerprint,s.revision,s.account_hash,'live',f.application_encrypted,s.credentials_encrypted,f.banks,f.expires_at) returning id into result;
 update public.conversation_financing set prompt_id=prompt.id,accept_id=answer.id,case_id=result where id=f.id;
 return result;
end$$;

create function public.start_conversation_financing(p_id uuid) returns boolean language plpgsql security invoker set search_path='' as $$
declare f public.conversation_financing; m public.manual_financing_cases; last_contact uuid;
begin
 select * into strict f from public.conversation_financing where id=p_id for update;
 if f.cancelled_at is not null or f.accept_id is null then return false;end if;
 select id into last_contact from public.messages where conversation_id=f.conversation_id and organization_id=f.organization_id and role='contact' order by created_at desc,id desc limit 1;
 if last_contact is distinct from f.accept_id or f.expires_at<=now() or not exists(select 1 from public.opportunities where id=f.opportunity_id and organization_id=f.organization_id and status='open' and operation='financing' and stage in ('interest_received','qualification','documentation','awaiting_simulation')) then
  perform public.manual_financing_cancel(f.organization_id,f.case_id);
  update public.conversation_financing set cancelled_at=now() where id=f.id;
  return false;
 end if;
 select * into strict m from public.manual_financing_cases where id=f.case_id and organization_id=f.organization_id and ai_origin;
 if not exists(select 1 from public.manual_financing_settings where organization_id=f.organization_id and revision=f.revision and enabled and mode='live') then
  perform public.manual_financing_cancel(f.organization_id,m.id);
  update public.conversation_financing set cancelled_at=now() where id=f.id;
  return false;
 end if;
 return public.manual_financing_gate(f.organization_id,m.id,m.account_hash,'start');
end$$;

create function public.apply_conversation_financing_stage() returns trigger language plpgsql security invoker set search_path='' as $$
declare f public.conversation_financing; o public.opportunities; dest text; action text;
begin
 if not new.ai_origin or new.mode<>'live' or new.revoked_at is not null or new.state not in ('processing','completed') then return new;end if;
 select * into f from public.conversation_financing where case_id=new.id and organization_id=new.organization_id and cancelled_at is null;
 if not found then return new;end if;
 select * into o from public.opportunities where id=f.opportunity_id and organization_id=f.organization_id and operation='financing' and status='open' for update;
 if not found or o.stage not in ('interest_received','qualification','documentation','awaiting_simulation','bank_analysis') then return new;end if;
 if exists(select 1 from jsonb_array_elements(new.results) r where r->>'status'='preapproved' and r->>'bank'=any(new.banks)) then
  dest:='conditions_approved_negotiation';action:='Confira a pré-aprovação e as condições na conversa.';
 elsif new.state='completed' and not exists(select 1 from unnest(new.banks) b where not exists(select 1 from jsonb_array_elements(new.results) r where r->>'bank'=b and r->>'status'='rejected')) then
  dest:='financing_rejected';action:='Confira com o banco se uma entrada maior permite outra proposta.';
 else
  dest:='bank_analysis';action:=case when new.state='completed' then 'Confira os bancos com simulação ou pendência no resumo interno.' else 'Acompanhe os resultados no resumo interno.' end;
 end if;
 if o.stage=dest and o.next_action=action then return new;end if;
 update public.opportunities set stage=dest,next_action=action,waiting_on=case when dest='bank_analysis' and new.state='processing' then 'bank_or_admin' else 'team' end,last_progress_at=now() where id=o.id;
 if o.stage<>dest then
  insert into public.opportunity_events(organization_id,opportunity_id,event_type,previous_value,new_value,evidence,changed_by_type)
  values(o.organization_id,o.id,'stage_changed',jsonb_build_object('stage',o.stage),jsonb_build_object('stage',dest,'case_id',new.id),'Retorno CredPro da ficha autorizada no WhatsApp','system');
 end if;
 return new;
end$$;
create trigger conversation_financing_stage after update of state,results on public.manual_financing_cases for each row when(new.ai_origin) execute function public.apply_conversation_financing_stage();
revoke all on function public.prepare_conversation_financing(uuid,uuid,uuid,uuid,text[],text,text,text),public.claim_conversation_financing(),public.accept_conversation_financing(uuid),public.start_conversation_financing(uuid),public.apply_conversation_financing_stage() from public,anon,authenticated;
grant execute on function public.prepare_conversation_financing(uuid,uuid,uuid,uuid,text[],text,text,text),public.claim_conversation_financing(),public.accept_conversation_financing(uuid),public.start_conversation_financing(uuid),public.apply_conversation_financing_stage() to service_role;
-- Closing a sale invalidates its pending authorization even if later reopened.
create function public.close_conversation_financing() returns trigger language plpgsql security definer set search_path='' as $$
declare pending_case uuid;
begin
 update public.conversation_financing set cancelled_at=now() where opportunity_id=new.id and cancelled_at is null returning case_id into pending_case;
 if pending_case is not null then perform public.manual_financing_cancel(new.organization_id,pending_case);end if;
 return new;
end$$;
create trigger close_conversation_financing after update of status,operation on public.opportunities for each row
 when(old.operation='financing' and old.status='open' and (new.status<>'open' or new.operation<>'financing')) execute function public.close_conversation_financing();
revoke all on function public.close_conversation_financing() from public,anon,authenticated;
grant execute on function public.close_conversation_financing() to service_role;

create function public.cancel_conversation_financing(p_id uuid,p_actor uuid) returns boolean language plpgsql security invoker set search_path='' as $$
declare f public.conversation_financing;
begin
 select f0.* into f from public.conversation_financing f0 join public.opportunities o on o.id=f0.opportunity_id and o.organization_id=f0.organization_id
 join public.conversations c on c.id=f0.conversation_id and c.organization_id=f0.organization_id
 where f0.id=p_id and coalesce(c.assigned_to,o.owner_id)=p_actor for update of f0;
 if not found then return false;end if;
 update public.conversation_financing set cancelled_at=coalesce(cancelled_at,now()) where id=f.id;
 if f.case_id is not null then perform public.manual_financing_cancel(f.organization_id,f.case_id);end if;
 return true;
end$$;
revoke all on function public.cancel_conversation_financing(uuid,uuid) from public,anon,authenticated;
grant execute on function public.cancel_conversation_financing(uuid,uuid) to service_role;
commit;
