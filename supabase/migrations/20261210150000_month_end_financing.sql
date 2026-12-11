-- A second decision belongs to a new case. The original application and results remain immutable.
alter table public.manual_financing_cases
 add column requery_parent uuid unique references public.manual_financing_cases(id),
 add column requery_due date,
 add column requery_authorized_at timestamptz,
 add column requery_authorized_by uuid,
 add column requery_opportunity uuid references public.opportunities(id);
create index manual_financing_requery_due on public.manual_financing_cases(requery_due)
 where requery_due is not null and revoked_at is null;
create unique index manual_financing_requery_deal on public.manual_financing_cases(requery_opportunity)
 where requery_authorized_at is not null;

create function public.financing_all_declined(c public.manual_financing_cases)
returns boolean language sql stable security invoker set search_path='' as $$
 select c.mode='live' and c.state='completed' and c.provider_id is not null and c.submitted_at is not null
 and c.revoked_at is null and c.requery_parent is null and cardinality(c.banks)>0
 and jsonb_array_length(c.results)=cardinality(c.banks)
 and not exists(select from unnest(c.banks) b where not exists(
  select from jsonb_array_elements(c.results) r where r->>'bank'=b and r->>'status'='rejected'));
$$;

-- Race-safe enrollment, also for historical applications. Never guess which open deal
-- owns a manual application. Match the CPF digest and require one financing opportunity.
create function public.enroll_financing_requery(p_org uuid,p_case uuid,p_actor uuid,p_cpf_hash text,p_due date)
returns boolean language plpgsql security invoker set search_path='' as $$
declare r public.manual_financing_cases; deals uuid[]; deal uuid;
begin
 select * into r from public.manual_financing_cases where id=p_case and organization_id=p_org for update;
 if not found or not public.financing_all_declined(r) or p_due is null
 or p_due<(now() at time zone 'America/Sao_Paulo')::date then return false;end if;
 select array_agg(distinct o.id) into deals from public.opportunities o
 join public.conversation_qualifications q on q.opportunity_id=o.id and q.organization_id=p_org and q.contact_id=o.contact_id
 where q.cpf_hash=p_cpf_hash and o.organization_id=p_org and o.operation='financing' and o.status='open'
 and (not r.ai_origin or exists(select from public.conversation_financing f where f.case_id=r.id
 and f.organization_id=p_org and f.opportunity_id=o.id and f.cancelled_at is null));
 if cardinality(deals) is distinct from 1 then return false;end if;
 deal:=deals[1];
 perform 1 from public.opportunities where id=deal and status='open' and operation='financing'
 and stage in ('interest_received','qualification','documentation','awaiting_simulation','bank_analysis','financing_rejected') for update;
 if not found then return false;end if;
 if r.requery_authorized_at is not null then return r.requery_due=p_due and r.requery_opportunity=deal;end if;
 update public.manual_financing_cases set requery_due=p_due,requery_authorized_at=now(),
 requery_authorized_by=p_actor,requery_opportunity=deal where id=r.id;
 return true;
exception when unique_violation then return false;
end$$;

create function public.invalidate_financing_requery() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.manual_financing_cases set requery_due=null where requery_opportunity=new.id and requery_due is not null;
 return new;
end$$;
create trigger invalidate_financing_requery after update of status,operation,stage on public.opportunities
 for each row when(new.status<>'open' or new.operation<>'financing' or new.stage not in
 ('interest_received','qualification','documentation','awaiting_simulation','bank_analysis','financing_rejected'))
 execute function public.invalidate_financing_requery();

-- Only the worker may claim a paid attempt. Write and rate-limit its intent before
-- sending HTTP. A rollback on a busy gate frees the slot without consuming the retry.
create function public.claim_financing_requery(p_org uuid,p_case uuid,p_today date,p_banks text[],p_min_days integer,p_revision uuid,p_cpf_hash text)
returns uuid language plpgsql security invoker set search_path='' as $$
declare r public.manual_financing_cases; s public.manual_financing_settings; child uuid;
begin
 if p_today is distinct from (now() at time zone 'America/Sao_Paulo')::date or p_min_days is null or p_min_days<0 then return null;end if;
 select * into r from public.manual_financing_cases where id=p_case and organization_id=p_org for update;
 if not found or not public.financing_all_declined(r) or r.requery_due is distinct from p_today
 or r.requery_authorized_at is null or r.requery_authorized_by is null or p_banks is null or not r.banks<@p_banks
 or p_today-(r.submitted_at at time zone 'America/Sao_Paulo')::date<p_min_days
 or exists(select from public.manual_financing_cases where requery_parent=r.id) then return null;end if;
 perform 1 from public.opportunities where id=r.requery_opportunity and organization_id=p_org and status='open'
 and operation='financing' and stage in ('interest_received','qualification','documentation','awaiting_simulation','bank_analysis','financing_rejected') for update;
 if not found then return null;end if;
 perform 1 from public.conversation_qualifications q join public.opportunities o
 on o.id=q.opportunity_id and o.organization_id=q.organization_id and o.contact_id=q.contact_id
 where o.id=r.requery_opportunity and q.organization_id=p_org and q.cpf_hash=p_cpf_hash for share of q;
 if not found then return null;end if;
 select * into s from public.manual_financing_settings where organization_id=p_org and enabled and mode='live'
 and revision=p_revision and account_hash=r.account_hash and r.banks<@banks for share;
 if not found then return null;end if;
 insert into public.manual_financing_cases(organization_id,seller_id,idempotency_key,fingerprint,config_revision,account_hash,mode,
 application_encrypted,credentials_encrypted,banks,consent_expires_at,requery_parent,requery_opportunity)
 values(p_org,coalesce(r.seller_id,r.requery_authorized_by),gen_random_uuid(),r.fingerprint,s.revision,s.account_hash,'live',
 r.application_encrypted,s.credentials_encrypted,r.banks,(p_today+1)::timestamp at time zone 'America/Sao_Paulo',r.id,r.requery_opportunity)
 returning id into child;
 if not public.manual_financing_gate(p_org,child,s.account_hash,'start') then raise sqlstate 'PT429';end if;
 update public.manual_financing_cases set requery_due=null where id=r.id;
 return child;
exception when sqlstate 'PT429' then return null;
end$$;
revoke all on function public.financing_all_declined(public.manual_financing_cases),public.enroll_financing_requery(uuid,uuid,uuid,text,date),
 public.claim_financing_requery(uuid,uuid,date,text[],integer,uuid,text),public.invalidate_financing_requery() from public,anon,authenticated;
grant execute on function public.financing_all_declined(public.manual_financing_cases),public.enroll_financing_requery(uuid,uuid,uuid,text,date),
 public.claim_financing_requery(uuid,uuid,date,text[],integer,uuid,text) to service_role;

create function public.month_end_result_event() returns trigger language plpgsql security invoker set search_path='' as $$
declare dest text; previous_stage text;
begin
 if new.state<>'completed' or old.state='completed' or new.revoked_at is not null then return new;end if;
 select stage into previous_stage from public.opportunities where id=new.requery_opportunity and organization_id=new.organization_id
 and status='open' and operation='financing' and stage in ('interest_received','qualification','documentation','awaiting_simulation','bank_analysis','financing_rejected') for update;
 if not found then return new;end if;
 dest:=case when exists(select from jsonb_array_elements(new.results) r where r->>'status'='preapproved') then 'conditions_approved_negotiation'
 when not exists(select from unnest(new.banks) b where not exists(select from jsonb_array_elements(new.results) r
 where r->>'bank'=b and r->>'status'='rejected')) then 'financing_rejected' else 'bank_analysis' end;
 update public.opportunities set stage=dest,waiting_on='team',last_progress_at=now(),
 next_action=case dest when 'conditions_approved_negotiation' then 'Confira a pré-aprovação na reconsulta de fechamento.'
 when 'financing_rejected' then 'Reconsulta encerrada. Avalie outra entrada com o cliente.'
 else 'Confira as pendências da reconsulta de fechamento.' end where id=new.requery_opportunity;
 insert into public.opportunity_events(organization_id,opportunity_id,event_type,previous_value,new_value,evidence,changed_by_type)
 values(new.organization_id,new.requery_opportunity,case when dest=previous_stage then 'next_action_updated' else 'stage_changed' end,
 jsonb_build_object('stage',previous_stage),jsonb_build_object('stage',dest,'case_id',new.id),'Resultado interno da reconsulta única de fechamento','system');
 return new;
end$$;
create trigger month_end_result_event after update of state,results on public.manual_financing_cases
 for each row when(new.requery_parent is not null) execute function public.month_end_result_event();
revoke all on function public.month_end_result_event() from public,anon,authenticated;
grant execute on function public.month_end_result_event() to service_role;

-- Revocation after dispatch stops publication of credit results while allowing
-- reconciliation of the known provider ID. Never submit a replacement.
create function public.revoke_financing_requery() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.manual_financing_cases set state='cancelled',revoked_at=new.revoked_at,results='[]'
 where requery_parent=new.id and revoked_at is null;
 return new;
end$$;
create trigger revoke_financing_requery after update of revoked_at on public.manual_financing_cases
 for each row when(old.revoked_at is null and new.revoked_at is not null and new.requery_parent is null)
 execute function public.revoke_financing_requery();
revoke all on function public.revoke_financing_requery() from public,anon,authenticated;

create function public.list_financing_month_end(p_org uuid,p_actor uuid,p_manager boolean,p_after uuid,p_limit int)
returns table(id uuid,organization_id uuid,mode text,state text,banks text[],results jsonb,application_encrypted text,
 ai_origin boolean,submitted_at timestamptz,revoked_at timestamptz,requery_parent uuid,requery_due date,requery_authorized_at timestamptz)
language sql stable security invoker set search_path='' as $$
 select c.id,c.organization_id,c.mode,c.state,c.banks,c.results,c.application_encrypted,c.ai_origin,c.submitted_at,
 c.revoked_at,c.requery_parent,c.requery_due,c.requery_authorized_at from public.manual_financing_cases c
 where c.organization_id=p_org and (p_after is null or c.id>p_after) and public.financing_all_declined(c)
 and (p_manager or c.seller_id=p_actor or exists(select from public.conversation_financing f
 join public.conversations v on v.id=f.conversation_id and v.organization_id=p_org
 join public.opportunities o on o.id=f.opportunity_id and o.organization_id=p_org
 where f.case_id=c.id and f.organization_id=p_org and f.cancelled_at is null and coalesce(v.assigned_to,o.owner_id)=p_actor))
 and not exists(select from public.manual_financing_cases child where child.requery_parent=c.id)
 and (c.requery_authorized_at is null or c.requery_due>=(now() at time zone 'America/Sao_Paulo')::date)
 and not exists(select from public.conversation_financing f join public.opportunities o on o.id=f.opportunity_id
 where f.case_id=c.id and (f.cancelled_at is not null or o.status<>'open' or o.operation<>'financing'))
 order by c.id limit greatest(1,least(p_limit,51));
$$;
revoke all on function public.list_financing_month_end(uuid,uuid,boolean,uuid,int) from public,anon,authenticated;
grant execute on function public.list_financing_month_end(uuid,uuid,boolean,uuid,int) to service_role;
