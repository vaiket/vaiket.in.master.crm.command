-- Proposed only. Preserve existing rows; permit idempotent service updates and equal-content recordings.
grant update on public.recordings to service_role;
drop index if exists public.recordings_checksum_unique_idx;
create index if not exists recordings_checksum_idx on public.recordings(checksum_sha256)
  where checksum_sha256 is not null;
