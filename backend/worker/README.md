# Calling worker boundary

This worker is intentionally a disabled cloud integration boundary. It must
claim one `call_queue_items` row through a Supabase RPC, validate consent and
do-not-contact rules, enforce one active call per SIM, then hand a call to the
Asterisk adapter only after Android audio injection is verified. It must never
dial while `DIALING_ENABLED` is false. No local PostgreSQL worker database is
required.
