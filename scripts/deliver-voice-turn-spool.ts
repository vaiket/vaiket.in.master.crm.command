import { deliverVoiceTurns } from "../lib/telephony/voice-turn-spool";

try {
  const result = await deliverVoiceTurns();
  console.log(JSON.stringify({ event: "voice_turn_spool_delivery", ...result }));
  if (result.pending) process.exitCode = 1;
} catch {
  console.error("Voice turn spool delivery could not run.");
  process.exitCode = 1;
}
