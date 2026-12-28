# Unrestricted manual test mode: local change

This change is prepared locally for `+917992458570`. It has not been applied to production or deployed.

Apply `202612280005_unrestricted_manual_test_mode.sql` before starting the corresponding application revision. It expects the already applied manual-number migration 004 and the reviewed admission and eligibility function source hashes. Migration 003 is independent and must not be reapplied for this change. Verify a current database backup and the current function definitions before applying 005.

The migration keeps the standard queue eligibility and call admission rules. Only manual eligibility for the verified number can bypass contact hours, the three-attempt daily cap, and the 15-minute recent-attempt cooldown. Consent, DNC, staff access, lead ownership, active agent selection, and the one-active-call guard remain in the existing admission path. No scheduler or redial is added.

For media turns, each reservation checks the server-created call attempt, conversation, AI agent, staff actor, and provider call ID when available. The database confirms the enabled exception and matching standalone lead before recording a `track_only` reservation. Groq STT, Groq LLM, and Sarvam TTS settle to measured usage. Failed or expired test reservations record zero confirmed cost. Test-only reservations are excluded from ordinary monthly, daily, and concurrent budget calculations, so other numbers keep their existing limits. The global `AI_SPENDING_KILL_SWITCH`, spending enable flag, provider credentials, and enabled budget policy still gate all provider requests.

To roll back after a code rollback, first stop new manual test calls and preserve the reservation rows. Restore the pre-005 definitions of `crm_manual_call_eligibility`, `crm_reserve_ai_budget`, and `crm_settle_ai_budget` from the verified schema backup; revoke execute on and drop `crm_ai_is_track_only_number` and `crm_reserve_ai_budget_for_call`. Keep the additive `track_only` and `call_attempt_id` columns and historical reservations until a separate data-retention review. Verify function grants and ordinary budget behavior before resuming calls.

Local checks: 31 migrations on disposable PostgreSQL, manual eligibility and AI budget SQL regressions, migration-order CDR regression, 65 unit tests, 3 API tests, voice call and media simulations, TypeScript, lint, and a clean production build. No provider call was initiated.
