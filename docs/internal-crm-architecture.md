# Vaiket CRM Command: internal operating model

Decision date: 2026-12-27. Vaiket CRM Command serves **one organization: Vaiket**. Its users are Vaiket employees and its agents are Vaiket-operated AI services. Customer businesses in `business_profiles` are sales subjects, not independently provisioned organizations.

## Architectural boundary

- One Vaiket operating environment with multiple employees, departments, assigned customers, and AI agents.
- No tenant ID, company onboarding, workspace switcher, subscription plan, or independent customer database is part of the design.
- The existing Next.js application, Supabase schema, Vobiz edge, and historical records remain the runtime baseline. This decision adds no migration and changes no production state.

## Current implementation and gaps

| Area | Existing source | Current state | Required internal capability |
| --- | --- | --- | --- |
| Employees and roles | `supabase/migrations/202612230001_crm_core.sql`, `public.profiles` | `admin`, `manager`, `agent` roles | Define founder, super-admin, manager, and sales executive permissions with a reviewed migration and employee lifecycle. |
| Customer assignment | `public.leads.owner_id`, `public.business_profiles`, `public.customer_contacts` | Lead ownership and associated customer records exist | Add department assignment only where business operations require it; preserve unassigned and historical records. |
| AI agents | `public.ai_agents`, `lib/ai/providers.ts` | Agent definitions and provider usage records exist | Establish service identities and trace AI work to an internal employee, department, agent, and model. |
| AI limits | `public.spending_limits`, `public.integration_usage` | Provider-wide limits are configuration; usage is recorded after provider work | Company-wide cap, department and agent allocations, model accounting, atomic reservations, settlement, expiry, and emergency stop. |
| Audit | Knowledge/import/consent/call audit tables | Several domain-specific histories exist | Unified administrative event history for employee, budget, agent, and customer-governance changes. |
| Customer intelligence | `public.customer_memory`, `call_ai_analysis`, Customer 360 UI | Legacy memory lacks evidence-linked versions | Persistent evidence, corrections, contradictions, review status, and score history. |

The desired capabilities in the final column are **not claimed as implemented**. Existing `spending_limits` rows should be interpreted as Vaiket-wide provider configuration, not as an atomic spending gate.

## Data and product priorities

Customer 360 is the operational center. Customer identity, interactions, recordings, transcripts, consent evidence, verified CRM fields, and human follow-ups remain linked to the customer. AI inferences must be source-linked and visibly distinguished from recorded facts before they are used in recommendations. Lead scores remain heuristic until labeled outcomes support calibration.

The engineering order is: persistent evidence-backed memory; intent and objection extraction; versioned scoring; budget-gated AI/provider operations; consent-aware follow-up and calling; founder operational overview; and end-to-end observability. Production dialing and deployment remain disabled pending approved validation.

## Migration and verification boundary

No multi-tenant infrastructure was introduced on the review branches. Existing records need no tenant-key backfill or destructive simplification. Future internal-role, department, audit, and budget migrations require a restored isolated Supabase staging copy and a separate verification report. The local PostgreSQL smoke runner does not certify employee permissions or Supabase-specific behavior.
