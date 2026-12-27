# Vaiket AI CRM

Private cloud-only internal CRM built with Next.js App Router, TypeScript, Tailwind CSS, Shadcn-style primitives, Lucide icons, and Recharts.

## Run locally

Requires Node.js 18.18+.

```bash
npm install
npm run dev
```

Then open `http://localhost:3000`. The app uses Supabase email/password authentication, protects CRM routes through middleware, and disables public signup.

## Supabase

Copy `.env.example` to `.env.local` and add the URL and publishable key from the existing Supabase project. The browser client is initialized through `lib/supabase/client.ts`; server routes use `lib/supabase/server.ts`; `middleware.ts` refreshes sessions and protects CRM routes. Do not place the Supabase service-role/secret key in a `NEXT_PUBLIC_` variable. Public signup is intentionally not implemented for this private CRM.

Apply the CRM schema and RLS policies with the Supabase CLI or SQL editor:

```bash
supabase db push
```

Apply migrations in this order: `202612230001_crm_core.sql` (CRM tables and consent/DNC controls), `202612230002_recordings.sql` (private recording metadata and RLS), then `202612230003_cloud_ai_operations.sql` (customer memory, transcripts, AI analysis, call events, SIM verification, usage/latency and spending limits). Calling is intentionally disabled until Android two-way cellular audio injection is verified. Groq Whisper Large V3 Turbo, OpenAI, Google Chirp 3 HD, Asterisk and Tigris credentials remain server-side only. WhatsApp remains excluded from the active architecture.

## Structure

- `app/` — App Router entry points, layout, global styles, and dashboard page
- `components/` — reusable UI primitives and future domain components
- `lib/` — shared utilities
