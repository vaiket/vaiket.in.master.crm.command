import os from "node:os";
import { readdir, statfs } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";

const checks = [
  ["crm", "http://127.0.0.1:5000/api/health/ready"],
  ["voice", "http://127.0.0.1:8787/healthz"],
];
if (process.env.MONITOR_PUBLIC_ENDPOINTS === "true") checks.push(
  ["command_tunnel", "https://command.vaiket.in/api/health/ready"],
  ["voice_tunnel", "https://voice.vaiket.in/healthz"],
);
const result = { event: "vaiket_monitor", time: new Date().toISOString(), checks: {}, metrics: {}, alerts: [] };
for (const [name, url] of checks) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), cache: "no-store" });
    result.checks[name] = response.status;
    if (!response.ok) result.alerts.push(`${name}_unavailable`);
  } catch { result.checks[name] = null; result.alerts.push(`${name}_unavailable`); }
}
const cpus = Math.max(1, os.cpus().length);
result.metrics.load1PerCpu = Math.round(os.loadavg()[0] / cpus * 100) / 100;
result.metrics.memoryUsedPercent = Math.round((1 - os.freemem() / os.totalmem()) * 100);
try {
  const disk = await statfs(process.env.MONITOR_DISK_PATH || "/var/lib/vaiket");
  result.metrics.diskUsedPercent = Math.round((1 - disk.bavail / disk.blocks) * 100);
} catch { result.metrics.diskUsedPercent = null; result.alerts.push("disk_metric_unavailable"); }
try {
  const files = await readdir(process.env.VOBIZ_RECORDING_SPOOL_DIR || "/var/lib/vaiket/voice/spool");
  result.metrics.pendingRecordings = files.filter(name => name.endsWith(".rec")).length;
  if (result.metrics.pendingRecordings > 0) result.alerts.push("recording_delivery_pending");
} catch { result.metrics.pendingRecordings = null; result.alerts.push("recording_spool_unavailable"); }
if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) {
  try {
    const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY,
      { auth: { autoRefreshToken: false, persistSession: false } });
    const oldCall = new Date(Date.now() - 20 * 60_000).toISOString();
    const oldRecording = new Date(Date.now() - 10 * 60_000).toISOString();
    const [calls, recordings, budgets] = await Promise.all([
      admin.from("call_attempts").select("id", { head: true, count: "exact" }).in("state", ["reserved", "accepted", "unconfirmed"]).lt("updated_at", oldCall).abortSignal(AbortSignal.timeout(5000)),
      admin.from("recordings").select("id", { head: true, count: "exact" }).in("status", ["uploading", "failed"]).lt("updated_at", oldRecording).abortSignal(AbortSignal.timeout(5000)),
      admin.from("ai_budget_reservations").select("id", { head: true, count: "exact" }).eq("state", "active").lt("expires_at", new Date().toISOString()).abortSignal(AbortSignal.timeout(5000)),
    ]);
    if (calls.error || recordings.error || budgets.error) throw new Error("Operational metric query failed");
    result.metrics.stuckCalls = calls.count ?? 0;
    result.metrics.stuckRecordings = recordings.count ?? 0;
    result.metrics.expiredAiReservations = budgets.count ?? 0;
    if (result.metrics.stuckCalls) result.alerts.push("stuck_calls");
    if (result.metrics.stuckRecordings) result.alerts.push("stuck_recordings");
    if (result.metrics.expiredAiReservations) result.alerts.push("ai_reservations_expired");
  } catch { result.alerts.push("database_metrics_unavailable"); }
} else result.alerts.push("database_metrics_unconfigured");
if (result.metrics.memoryUsedPercent >= 85) result.alerts.push("memory_high");
if (result.metrics.diskUsedPercent !== null && result.metrics.diskUsedPercent >= 85) result.alerts.push("disk_high");
if (result.metrics.load1PerCpu >= 2) result.alerts.push("cpu_load_high");
console.log(JSON.stringify(result));
if (result.alerts.length) process.exitCode = 1;
