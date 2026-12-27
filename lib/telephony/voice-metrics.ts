const LIMIT = 512;
const values = new Map<string, number[]>();
const observed = new Set<string>();

function percentile(samples: number[], fraction: number) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return Math.round(sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]);
}

export function observeVoiceMetric(key: string, name: string, value: number | null) {
  if (!key || !Number.isFinite(value) || value! < 0) return false;
  const id = `${key}:${name}`;
  if (observed.has(id)) return false;
  observed.add(id);
  if (observed.size > LIMIT * 16) observed.clear();
  const samples = values.get(name) ?? [];
  samples.push(value!);
  if (samples.length > LIMIT) samples.shift();
  values.set(name, samples);
  return true;
}

export function voiceMetricSnapshot() {
  return Object.fromEntries([...values].map(([name, samples]) => [name, {
    count: samples.length, p50: percentile(samples, 0.50), p95: percentile(samples, 0.95), p99: percentile(samples, 0.99),
  }]));
}
