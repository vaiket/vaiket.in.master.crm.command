-- Dynamic Knowledge Base module. Additive, rerunnable and RLS-protected.
create table if not exists public.knowledge_bases (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  status text not null default 'draft' check (status in ('draft','published','archived')),
  policy_expires_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.knowledge_base_categories (
  id uuid primary key default gen_random_uuid(), knowledge_base_id uuid not null references public.knowledge_bases(id) on delete cascade,
  name text not null, slug text not null, description text not null default '', sort_order integer not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (knowledge_base_id, slug)
);
create table if not exists public.knowledge_base_tags (
  id uuid primary key default gen_random_uuid(), knowledge_base_id uuid not null references public.knowledge_bases(id) on delete cascade,
  name text not null, slug text not null, created_at timestamptz not null default now(), unique (knowledge_base_id, slug)
);
create table if not exists public.knowledge_base_documents (
  id uuid primary key default gen_random_uuid(), knowledge_base_id uuid not null references public.knowledge_bases(id) on delete cascade,
  category_id uuid references public.knowledge_base_categories(id) on delete set null, title text not null, slug text not null,
  content text not null default '', source_url text, mime_type text, status text not null default 'draft' check (status in ('draft','published','archived')),
  policy_expires_at timestamptz, version integer not null default 1, checksum text, published_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null, updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (knowledge_base_id, slug)
);
create table if not exists public.knowledge_base_document_tags (
  document_id uuid not null references public.knowledge_base_documents(id) on delete cascade,
  tag_id uuid not null references public.knowledge_base_tags(id) on delete cascade, primary key (document_id, tag_id)
);
create table if not exists public.knowledge_base_faqs (
  id uuid primary key default gen_random_uuid(), knowledge_base_id uuid not null references public.knowledge_bases(id) on delete cascade,
  category_id uuid references public.knowledge_base_categories(id) on delete set null, question text not null, answer text not null default '',
  status text not null default 'draft' check (status in ('draft','published','archived')), policy_expires_at timestamptz,
  sort_order integer not null default 0, version integer not null default 1, created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.knowledge_base_versions (
  id uuid primary key default gen_random_uuid(), knowledge_base_id uuid not null references public.knowledge_bases(id) on delete cascade,
  document_id uuid references public.knowledge_base_documents(id) on delete cascade, faq_id uuid references public.knowledge_base_faqs(id) on delete cascade,
  version integer not null, snapshot jsonb not null default '{}'::jsonb, change_note text not null default '', created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(), check ((document_id is not null) <> (faq_id is not null))
);
create table if not exists public.knowledge_base_audit_logs (
  id uuid primary key default gen_random_uuid(), knowledge_base_id uuid not null references public.knowledge_bases(id) on delete cascade,
  entity_type text not null, entity_id uuid, action text not null, actor_id uuid references public.profiles(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);

create index if not exists knowledge_bases_status_idx on public.knowledge_bases(status, updated_at desc);
create index if not exists kb_categories_base_idx on public.knowledge_base_categories(knowledge_base_id, sort_order);
create index if not exists kb_tags_base_idx on public.knowledge_base_tags(knowledge_base_id, name);
create index if not exists kb_documents_base_status_idx on public.knowledge_base_documents(knowledge_base_id, status, updated_at desc);
create index if not exists kb_documents_expiry_idx on public.knowledge_base_documents(policy_expires_at);
create index if not exists kb_faqs_base_status_idx on public.knowledge_base_faqs(knowledge_base_id, status, sort_order);
create index if not exists kb_versions_entity_idx on public.knowledge_base_versions(knowledge_base_id, document_id, faq_id, version desc);
create index if not exists kb_audit_base_created_idx on public.knowledge_base_audit_logs(knowledge_base_id, created_at desc);

create or replace function public.set_knowledge_base_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
drop trigger if exists knowledge_bases_updated_at on public.knowledge_bases;
create trigger knowledge_bases_updated_at before update on public.knowledge_bases for each row execute function public.set_knowledge_base_updated_at();
drop trigger if exists kb_categories_updated_at on public.knowledge_base_categories;
create trigger kb_categories_updated_at before update on public.knowledge_base_categories for each row execute function public.set_knowledge_base_updated_at();
drop trigger if exists kb_documents_updated_at on public.knowledge_base_documents;
create trigger kb_documents_updated_at before update on public.knowledge_base_documents for each row execute function public.set_knowledge_base_updated_at();
drop trigger if exists kb_faqs_updated_at on public.knowledge_base_faqs;
create trigger kb_faqs_updated_at before update on public.knowledge_base_faqs for each row execute function public.set_knowledge_base_updated_at();

alter table public.knowledge_bases enable row level security;
alter table public.knowledge_base_categories enable row level security;
alter table public.knowledge_base_tags enable row level security;
alter table public.knowledge_base_documents enable row level security;
alter table public.knowledge_base_document_tags enable row level security;
alter table public.knowledge_base_faqs enable row level security;
alter table public.knowledge_base_versions enable row level security;
alter table public.knowledge_base_audit_logs enable row level security;
drop policy if exists "staff manage knowledge bases" on public.knowledge_bases;
create policy "staff manage knowledge bases" on public.knowledge_bases for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff manage knowledge base categories" on public.knowledge_base_categories;
create policy "staff manage knowledge base categories" on public.knowledge_base_categories for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff manage knowledge base tags" on public.knowledge_base_tags;
create policy "staff manage knowledge base tags" on public.knowledge_base_tags for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff manage knowledge base documents" on public.knowledge_base_documents;
create policy "staff manage knowledge base documents" on public.knowledge_base_documents for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff manage knowledge base document tags" on public.knowledge_base_document_tags;
create policy "staff manage knowledge base document tags" on public.knowledge_base_document_tags for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff manage knowledge base faqs" on public.knowledge_base_faqs;
create policy "staff manage knowledge base faqs" on public.knowledge_base_faqs for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff read knowledge base versions" on public.knowledge_base_versions;
create policy "staff read knowledge base versions" on public.knowledge_base_versions for select to authenticated using (public.is_staff());
drop policy if exists "staff manage knowledge base audit logs" on public.knowledge_base_audit_logs;
create policy "staff manage knowledge base audit logs" on public.knowledge_base_audit_logs for all to authenticated using (public.is_staff()) with check (public.is_staff());
grant select, insert, update, delete on public.knowledge_bases, public.knowledge_base_categories, public.knowledge_base_tags, public.knowledge_base_documents, public.knowledge_base_document_tags, public.knowledge_base_faqs, public.knowledge_base_versions, public.knowledge_base_audit_logs to authenticated;
