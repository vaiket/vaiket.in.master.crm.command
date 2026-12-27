-- Disposable local database fixture only. Every label is explicitly synthetic.
-- Do not apply this file to production or use its phone for communications.
insert into auth.users(id,raw_user_meta_data) values
  ('10000000-0000-4000-8000-000000000001','{"full_name":"SYNTHETIC QA Manager"}');
-- Explicitly provision the first synthetic admin; signup no longer creates a profile.
insert into public.profiles(id,full_name,role) values
  ('10000000-0000-4000-8000-000000000001','SYNTHETIC QA Manager','admin');
insert into public.ai_agents(id,name) values
  ('20000000-0000-4000-8000-000000000001','SYNTHETIC QA Agent');

insert into public.business_profiles(id,company_name,city,category,source,notes,created_by)
values ('40000000-0000-4000-8000-000000000001','SYNTHETIC Example Works','Test City',
  'Test category','SYNTHETIC local fixture','Interested in a test proposal.',
  '10000000-0000-4000-8000-000000000001');
insert into public.business_phone_numbers(id,business_id,phone_raw,phone_normalized,is_primary,source)
values ('50000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001',
  '+19995550101','+19995550101',true,'SYNTHETIC local fixture');
insert into public.leads(id,owner_id,business_id,name,company,phone,status,source,notes,metadata)
values ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000001','SYNTHETIC Sample Buyer','SYNTHETIC Example Works',
  '+19995550101','interested','SYNTHETIC local fixture','Asked for a test proposal.',
  '{"budget":"Test budget only","preferences":"Email summary after human review","objections":"Needs pricing details"}');
insert into public.customer_contacts(business_id,lead_id,business_phone_id,display_name,contact_role)
values ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',
  '50000000-0000-4000-8000-000000000001','SYNTHETIC Contact','Buyer');
insert into public.call_history(id,lead_id,phone,outcome,duration_seconds,transcript,started_at)
values ('60000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',
  '+19995550101','completed',75,'This is a synthetic transcript for QA only.',now() - interval '1 day');
insert into public.call_transcripts(call_history_id,provider,transcript,segments)
values ('60000000-0000-4000-8000-000000000001','synthetic-fixture',
  'This is a synthetic transcript for QA only.',
  '[{"start":0,"end":4,"text":"This is a synthetic transcript for QA only."}]');
insert into public.call_ai_analysis(call_history_id,provider,model,summary,confidence)
values ('60000000-0000-4000-8000-000000000001','synthetic-fixture','synthetic-v1',
  'Synthetic summary: requested a test proposal.',0.7);
insert into public.recordings(call_history_id,lead_id,direction,status,original_filename)
values ('60000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',
  'outgoing','processing','SYNTHETIC-no-audio');
insert into public.conversations(id,lead_id,channel)
values ('70000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','internal');
insert into public.conversation_messages(conversation_id,sender,content)
values ('70000000-0000-4000-8000-000000000001','customer','SYNTHETIC: Please send test pricing.');
insert into public.follow_ups(lead_id,title,due_at,notes)
values ('30000000-0000-4000-8000-000000000001','SYNTHETIC: Review test proposal',
  now() + interval '1 day','Human review only; do not communicate.');
insert into public.lead_activity_events(lead_id,activity_type,summary)
values ('30000000-0000-4000-8000-000000000001','status_changed','SYNTHETIC: Moved to interested.');
insert into public.customer_memory(lead_id,summary)
values ('30000000-0000-4000-8000-000000000001','SYNTHETIC legacy memory; unverified.');

do $$ begin
  if (select count(*) from public.call_history where lead_id = '30000000-0000-4000-8000-000000000001') <> 1
    or (select count(*) from public.conversation_messages where conversation_id = '70000000-0000-4000-8000-000000000001') <> 1
    or (select count(*) from public.follow_ups where lead_id = '30000000-0000-4000-8000-000000000001') <> 1 then
    raise exception 'Synthetic Customer 360 fixture incomplete';
  end if;
end $$;
