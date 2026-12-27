# Live Supabase compatibility: read-only inspection

Inspected on 2026-12-27 through the configured Supabase project using metadata/count queries and `/auth/v1/settings`. The database session forced `default_transaction_read_only=on`, SSL, a 15-second statement timeout, and a 3-second lock timeout. No production rows were changed or printed. No live migration was applied.

## Before-migration inventory

| Area | Observed rows |
| --- | ---: |
| Auth users / staff profiles | 1 / 1 |
| Leads / business profiles / business phone numbers | 39 / 32 / 36 |
| Conversations / messages | 38 / 208 |
| Call history / call events / recordings | 29 / 1,168 / 16 |

The public schema has 40 tables with RLS enabled, 42 policies, and 91 indexes. A metadata query found 76 broad `anon`/`authenticated` grants including `TRUNCATE`; actual API exposure of those grants was not tested. There are 10 public RPC functions visible. The repo migration ledger `supabase_migrations.schema_migrations` is absent, so applied versions cannot be inferred from filenames. The live function list includes `crm_list_businesses` but lacks `crm_admit_vobiz_call`, `crm_record_vobiz_callback`, `crm_get_or_create_inbound_conversation`, and the new employee and AI budget RPCs. This is material schema drift from the repository chain.

Supabase Auth reports `disable_signup: false`: public signup is still enabled. The `on_auth_user_created` trigger and `handle_new_user` function remain present. The `profiles_id_fkey` and `call_history_lead_id_fkey` constraints still use `ON DELETE CASCADE`. Existing local migration 010 proposes changes to these objects, but it is not active in production.

## Compatibility decision

**Do not apply migrations 010, 011, or 012 to live Supabase yet.** Migration 010 is not a substitute for the missing earlier call RPCs; replaying all repository migrations blindly could collide with manually applied objects or alter access to existing data. Migration 011 adds AI budget tables/RPCs and is required before enabling AI spending. Migration 012 changes recording update grants and the checksum index and is required before the new recording delivery path is deployed. None is live.

The current single Auth user/profile cannot establish admin, manager, agent, or cross-agent behavior in production. Isolated SQL fixtures verify those boundaries in a disposable database, but live role and ownership tests require approved test identities and known non-customer fixtures. Do not infer live permission correctness from RLS being enabled.

## Non-destructive reconciliation plan

1. Freeze production dialing and take an encrypted PostgreSQL backup plus independent Tigris object backup. Restore both to an isolated environment and compare row counts, object hashes, grants, RLS, and Auth configuration.
2. Export live schema metadata only: tables, columns, constraints, indexes, policies, grants, functions/signatures, triggers, publications, and role inheritance. Compare object definitions against all repository migrations, especially 202612270001 through 012. Establish a reviewed baseline record for migrations already present; never mark a version applied by guesswork.
3. Write a forward-only reconciliation migration tailored to the observed schema, with explicit preconditions and no table reset, truncation, or customer row deletion. Test it against the restored copy and measure lock duration. Verify the row counts above and representative links from calls to leads and recordings.
4. In a separately approved change window, disable public signup in Supabase Auth, apply the reviewed migration sequence, and verify the trigger removal, foreign keys, grants, RPC signatures, and RLS with unprovisioned/admin/manager/two-agent identities.
5. If validation fails, leave dialing disabled, retain the original database and backup, and prepare a forward correction. A restore or cutover requires separate approval and a current object backup.

The broad grants should be reviewed against the actual role graph and direct database access before revocation. `TRUNCATE` is not a normal PostgREST table method, but its presence is still an access-control review item. No grant was changed during this inspection.
