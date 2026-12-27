// Render the real intelligence component with synthetic records for a browser screenshot.
// This does not exercise Supabase, authentication, or end-to-end interactions.
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntelligencePanel } from "../components/customer360/intelligence-panel";
import type { CustomerDetail } from "../lib/crm/customer360";

const now = new Date();
const prior = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
const detail = {
  lead: { id: "30000000-0000-4000-8000-000000000001", status: "qualified", updated_at: prior,
    metadata: { objections: "SYNTHETIC: needs pricing details" },
    contact_start_local: "09:00", contact_end_local: "18:00", contact_timezone: "Asia/Kolkata" },
  calls: [{ id: "60000000-0000-4000-8000-000000000001", duration_seconds: 75, started_at: prior }],
  messages: [{ id: "80000000-0000-4000-8000-000000000001", sender: "customer", created_at: prior,
    content: "SYNTHETIC: Please send test pricing." }],
  followUps: [{ id: "90000000-0000-4000-8000-000000000001", created_at: prior, completed_at: null }],
  analyses: [{ id: "a0000000-0000-4000-8000-000000000001", call_history_id: "60000000-0000-4000-8000-000000000001",
    created_at: prior, model: "synthetic-v1", confidence: 0.7,
    summary: "SYNTHETIC QA summary: a test customer asked for a pricing proposal." }],
  memory: null, eligibility: { eligible: true, reason: "eligible" }, eligibilityError: null,
} as unknown as CustomerDetail;

const cssName = readdirSync(join(".next", "static", "css")).find(name => name.endsWith(".css"));
if (!cssName) throw new Error("Build CSS not found; run npm run build first.");
const css = readFileSync(join(".next", "static", "css", cssName), "utf8");
const panel = renderToStaticMarkup(React.createElement(IntelligencePanel, { detail, onOpenCall: () => undefined }));
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Synthetic Customer 360 QA preview</title><style>${css}</style><style>body{margin:0;background:#f7f9fc;color:#172030;font-family:Arial,sans-serif}.preview{width:440px;margin:0 auto}.banner{padding:14px 20px;background:#1f2937;color:white;font-size:13px;font-weight:700;letter-spacing:.08em}aside{min-height:1100px}</style></head><body><div class="preview"><div class="banner">SYNTHETIC QA COMPONENT PREVIEW</div>${panel}</div></body></html>`;
mkdirSync(".runtime", { recursive: true });
writeFileSync(join(".runtime", "customer360-intelligence-synthetic.html"), html);
console.log("Rendered .runtime/customer360-intelligence-synthetic.html from the real component.");
