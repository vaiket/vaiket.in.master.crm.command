create type public.recording_status as enum ('processing','uploading','ready','failed');
create table public.recordings (
  id uuid primary key default gen_random_uuid(), call_history_id uuid references public.call_history(id) on delete set null, lead_id uuid references public.leads(id) on delete set null,
  direction text not null check (direction in ('incoming','outgoing')), status public.recording_status not null default 'processing', object_key text unique,
  original_filename text, content_type text not null default 'audio/mpeg', format text not null default 'mp3', bitrate_kbps integer not null default 32,
  sample_rate_hz integer not null default 16000, channels integer not null default 1, size_bytes bigint not null default 0, duration_seconds integer not null default 0,
  checksum_sha256 text, upload_attempts integer not null default 0, last_error text, retention_approved_until timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index recordings_status_idx on public.recordings(status); create index recordings_created_at_idx on public.recordings(created_at desc);
create unique index recordings_checksum_unique_idx on public.recordings(checksum_sha256) where checksum_sha256 is not null;
alter table public.recordings enable row level security;
create policy "staff can read recordings" on public.recordings for select to authenticated using (public.is_staff());
create policy "staff can create recordings" on public.recordings for insert to authenticated with check (public.is_staff());
create policy "staff can update recordings" on public.recordings for update to authenticated using (public.is_staff()) with check (public.is_staff());
alter publication supabase_realtime add table public.recordings;
grant select, insert, update, delete on public.recordings to authenticated;
