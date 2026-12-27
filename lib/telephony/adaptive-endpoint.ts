export function adaptiveEndpointSilenceMs(input: {
  speechMs: number;
  noiseFloor: number;
  baseMs: number;
  minMs: number;
  maxMs: number;
}) {
  if (input.speechMs < 500 || input.noiseFloor > 120) return input.maxMs;
  if (input.speechMs >= 1200 && input.noiseFloor < 60) return input.minMs;
  return input.baseMs;
}
