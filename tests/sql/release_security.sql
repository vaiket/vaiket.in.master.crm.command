-- Local-only security regression; fixtures from production_security.sql.
do $$ declare t record; begin
  for t in select c.oid, c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','p')
  loop
    if has_table_privilege('anon',t.oid,'SELECT')
      or has_table_privilege('authenticated',t.oid,'TRUNCATE')
      or has_table_privilege('authenticated',t.oid,'TRIGGER')
      or has_table_privilege('authenticated',t.oid,'MAINTAIN')
      or has_table_privilege('authenticated',t.oid,'REFERENCES') then
      raise exception 'Unsafe grant on %',t.relname;
    end if;
  end loop;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000005',false);
do $$ begin
  begin
    insert into public.conversations(channel,created_by)
      values ('call','10000000-0000-4000-8000-000000000006');
    raise exception 'Forged conversation ownership accepted';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
