-- Agent-scoped, PostgreSQL-native knowledge retrieval. Additive and RLS-protected.
alter table public.ai_agents
  add column if not exists master_instructions text not null default '',
  add column if not exists master_instructions_required boolean not null default true;

create table if not exists public.ai_agent_knowledge_scopes (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.ai_agents(id) on delete cascade,
  knowledge_base_id uuid not null references public.knowledge_bases(id) on delete cascade,
  category_id uuid references public.knowledge_base_categories(id) on delete cascade,
  document_id uuid references public.knowledge_base_documents(id) on delete cascade,
  include_faqs boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (agent_id, knowledge_base_id, category_id, document_id)
);

create table if not exists public.ai_knowledge_retrievals (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.ai_agents(id) on delete cascade,
  query_text text not null default '',
  language text not null default 'auto',
  provider text,
  model text,
  source_count integer not null default 0,
  context_chars integer not null default 0,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.ai_knowledge_retrieval_sources (
  id uuid primary key default gen_random_uuid(),
  retrieval_id uuid not null references public.ai_knowledge_retrievals(id) on delete cascade,
  source_type text not null check (source_type in ('document', 'faq', 'master_instructions')),
  source_id uuid,
  title text not null,
  relevance_score numeric not null default 0,
  version integer,
  content_chars integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists ai_agent_knowledge_scopes_agent_idx on public.ai_agent_knowledge_scopes(agent_id, knowledge_base_id);
create index if not exists ai_agent_knowledge_scopes_document_idx on public.ai_agent_knowledge_scopes(document_id);
create index if not exists ai_knowledge_retrievals_agent_created_idx on public.ai_knowledge_retrievals(agent_id, created_at desc);
create index if not exists ai_knowledge_retrieval_sources_retrieval_idx on public.ai_knowledge_retrieval_sources(retrieval_id);
create index if not exists kb_documents_search_idx on public.knowledge_base_documents using gin (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(content, '')));
create index if not exists kb_faqs_search_idx on public.knowledge_base_faqs using gin (to_tsvector('simple', coalesce(question, '') || ' ' || coalesce(answer, '')));

create or replace function public.retrieve_agent_knowledge(
  p_agent_id uuid,
  p_query text default '',
  p_max_sources integer default 8
)
returns table (
  source_type text,
  source_id uuid,
  title text,
  content text,
  category_id uuid,
  relevance_score real,
  version integer,
  policy_expires_at timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  with scopes as (
    select * from public.ai_agent_knowledge_scopes where agent_id = p_agent_id
  ),
  docs as (
    select 'document'::text as source_type, d.id as source_id, d.title,
      d.content, d.category_id,
      case when nullif(trim(p_query), '') is null then 0::real
        else ts_rank_cd(to_tsvector('simple', coalesce(d.title, '') || ' ' || coalesce(d.content, '')), websearch_to_tsquery('simple', p_query)) end as relevance_score,
      d.version, d.policy_expires_at
    from public.knowledge_base_documents d
    join public.knowledge_bases b on b.id = d.knowledge_base_id
    where d.status = 'published'
      and (d.policy_expires_at is null or d.policy_expires_at > now())
      and b.status = 'published'
      and (b.policy_expires_at is null or b.policy_expires_at > now())
      and exists (select 1 from scopes s where s.knowledge_base_id = d.knowledge_base_id
        and (s.category_id is null or s.category_id = d.category_id)
        and (s.document_id is null or s.document_id = d.id))
  ),
  faqs as (
    select 'faq'::text as source_type, f.id as source_id,
      f.question as title, f.answer as content, f.category_id,
      case when nullif(trim(p_query), '') is null then 0::real
        else ts_rank_cd(to_tsvector('simple', coalesce(f.question, '') || ' ' || coalesce(f.answer, '')), websearch_to_tsquery('simple', p_query)) end as relevance_score,
      f.version, f.policy_expires_at
    from public.knowledge_base_faqs f
    join public.knowledge_bases b on b.id = f.knowledge_base_id
    where f.status = 'published'
      and (f.policy_expires_at is null or f.policy_expires_at > now())
      and b.status = 'published'
      and (b.policy_expires_at is null or b.policy_expires_at > now())
      and exists (select 1 from scopes s where s.include_faqs
        and s.knowledge_base_id = f.knowledge_base_id
        and (s.category_id is null or s.category_id = f.category_id))
  )
  select * from (select * from docs union all select * from faqs) knowledge
  where nullif(trim(p_query), '') is null or relevance_score > 0
  order by relevance_score desc, title asc
  limit greatest(1, least(coalesce(p_max_sources, 8), 20));
$$;

alter table public.ai_agent_knowledge_scopes enable row level security;
alter table public.ai_knowledge_retrievals enable row level security;
alter table public.ai_knowledge_retrieval_sources enable row level security;
drop policy if exists "staff manage agent knowledge scopes" on public.ai_agent_knowledge_scopes;
create policy "staff manage agent knowledge scopes" on public.ai_agent_knowledge_scopes for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff manage knowledge retrievals" on public.ai_knowledge_retrievals;
create policy "staff manage knowledge retrievals" on public.ai_knowledge_retrievals for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff manage knowledge retrieval sources" on public.ai_knowledge_retrieval_sources;
create policy "staff manage knowledge retrieval sources" on public.ai_knowledge_retrieval_sources for all to authenticated using (public.is_staff()) with check (public.is_staff());
grant select, insert, update, delete on public.ai_agent_knowledge_scopes, public.ai_knowledge_retrievals, public.ai_knowledge_retrieval_sources to authenticated;
grant execute on function public.retrieve_agent_knowledge(uuid, text, integer) to authenticated;
