-- A matching, explicitly terminal Vobiz CDR can recover a call whose hangup webhook never arrived.
-- Migration 004 is already applied in production; this file does not replace eligibility or admission functions.
-- Review any pre-existing CDR function instead of silently replacing or overloading it.
do $preflight$
declare v_missing text;
begin
  if to_regprocedure('public.crm_finalize_vobiz_cdr(text,timestamptz,integer,integer)') is not null
    or to_regprocedure('public.crm_finalize_vobiz_cdr(text,timestamptz,integer,integer,text)') is not null then
    raise exception 'Existing CDR finalizer requires a reviewed compatibility migration';
  end if;
  select string_agg(required.relation || '.' || required.column_name, ', ')
    into v_missing
    from (values
      ('call_history','id'), ('call_history','provider_call_id'), ('call_history','started_at'),
      ('call_history','ended_at'), ('call_history','outcome'), ('call_history','duration_seconds'),
      ('call_history','transcript'), ('call_history','provider_state_at'),
      ('call_attempts','id'), ('call_attempts','provider_call_id'), ('call_attempts','call_history_id'),
      ('call_attempts','conversation_id'), ('call_attempts','state'), ('call_attempts','state_at'),
      ('call_attempts','updated_at'), ('conversations','id'), ('conversations','status'),
      ('conversations','last_message_at'), ('conversation_messages','conversation_id'),
      ('conversation_messages','sender'), ('conversation_messages','content'),
      ('conversation_messages','created_at'), ('call_events','call_history_id'),
      ('call_events','event_type'), ('call_events','event_key'), ('call_events','payload')
    ) as required(relation,column_name)
    where not exists (select 1 from pg_attribute a
      where a.attrelid = to_regclass('public.' || required.relation)
        and a.attname = required.column_name and a.attnum > 0 and not a.attisdropped);
  if v_missing is not null then raise exception 'CDR migration missing columns: %', v_missing; end if;
  if not exists (select 1 from pg_class c join pg_index i on i.indexrelid = c.oid
      where c.oid = to_regclass('public.call_events_event_key_unique') and i.indisunique) then
    raise exception 'CDR event-key unique index is required';
  end if;
end $preflight$;

-- The caller must first fetch the CDR from Vobiz; this function only accepts service-role calls.
create or replace function public.crm_finalize_vobiz_cdr(
  p_call_id text, p_ended_at timestamptz, p_duration integer, p_bill_duration integer, p_outcome text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_history public.call_history%rowtype;
  v_attempt public.call_attempts%rowtype;
  v_event_key text;
  v_transcript text;
begin
  if auth.role() <> 'service_role' then raise exception 'Service role required' using errcode = '42501'; end if;
  if nullif(trim(coalesce(p_call_id,'')),'') is null or p_ended_at is null
    or p_duration is null or p_duration < 0 or p_duration > 86400
    or p_bill_duration is null or p_bill_duration < 0 or p_bill_duration > 86400
    or p_outcome is null or p_outcome not in ('completed','failed','busy','no-answer','canceled','cancelled','rejected') then
    raise exception 'Invalid CDR fields';
  end if;
  select * into v_attempt from public.call_attempts where provider_call_id = p_call_id for update;
  select * into v_history from public.call_history where provider_call_id = p_call_id for update;
  if not found then return jsonb_build_object('closed',false,'reason','call_not_found'); end if;
  if p_ended_at < v_history.started_at - interval '1 minute' or p_ended_at > now() + interval '1 minute' then
    raise exception 'CDR end time outside call lifetime';
  end if;
  if v_history.ended_at is not null then return jsonb_build_object('closed',false,'reason','already_terminal'); end if;

  if v_attempt.id is not null and v_attempt.call_history_id <> v_history.id then
    raise exception 'Provider call association mismatch';
  end if;
  if v_attempt.conversation_id is not null then
    select string_agg(case when sender = 'customer' then 'Customer' else 'Agent' end || ': ' || content, E'\n' order by created_at)
      into v_transcript from public.conversation_messages where conversation_id = v_attempt.conversation_id;
  end if;
  v_event_key := 'vobiz:cdr:' || p_call_id;
  update public.call_history set outcome = p_outcome,
    ended_at = greatest(p_ended_at,started_at), duration_seconds = p_duration,
    transcript = coalesce(v_transcript,transcript),
    provider_state_at = greatest(coalesce(provider_state_at,p_ended_at),p_ended_at)
    where id = v_history.id and ended_at is null;
  insert into public.call_events(call_history_id,event_type,event_key,payload)
    values (v_history.id,'vobiz.cdr_recovered',v_event_key,
      jsonb_build_object('CallUUID',p_call_id,'Duration',p_duration,
        'BillDuration',p_bill_duration,'EndTime',p_ended_at,'CallStatus',p_outcome,'source','provider_cdr'))
    on conflict do nothing;
  if v_attempt.id is not null then
    update public.call_attempts set state = 'completed',
      state_at = greatest(state_at,p_ended_at), updated_at = now() where id = v_attempt.id;
    update public.conversations set status = 'closed', last_message_at = now()
      where id = v_attempt.conversation_id;
  end if;
  return jsonb_build_object('closed',true);
end $$;
revoke all on function public.crm_finalize_vobiz_cdr(text,timestamptz,integer,integer,text) from public, authenticated;
grant execute on function public.crm_finalize_vobiz_cdr(text,timestamptz,integer,integer,text) to service_role;
