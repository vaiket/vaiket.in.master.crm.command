"""Safe cloud queue-worker boundary. Real dialing stays disabled by default."""
import os
import time

DIALING_ENABLED = os.getenv("DIALING_ENABLED", "false").lower() == "true"

def claim_next_call() -> None:
    # Production claiming must be a Supabase RPC that atomically locks one row,
    # enforces consent/DNC/schedule/retry rules, and allows one active call per SIM.
    if not DIALING_ENABLED:
        return
    if os.getenv("AUDIO_INJECTION_VERIFIED", "false").lower() != "true":
        raise RuntimeError("Asterisk dialing is blocked until Android audio injection is verified")
    raise NotImplementedError("Queue claim RPC and verified Asterisk media bridge are not enabled")

def run() -> None:
    while True:
        claim_next_call()
        time.sleep(5)

if __name__ == "__main__":
    run()
