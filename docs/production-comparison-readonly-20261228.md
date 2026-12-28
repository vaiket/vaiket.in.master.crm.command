# Production comparison worksheet (read only)

**Status: PENDING.** This worksheet has not been run against the VPS. Record observed values and the operator's date before the consolidated release. Compare names, versions, paths, permissions and nonsecret settings; do not copy credential contents into this document. Stop if a VPS-only change would be overwritten, and incorporate it into the reviewed release first.

| Item to compare on the VPS | Repository target | Observation / disposition |
| --- | --- | --- |
| Current CRM/Voice release and prior release | Both services resolve `/opt/vaiket/current` to the same version under `/opt/vaiket/releases`; prior version remains available. | Pending |
| Independent SaaS identity | Its own service/process owns port 3000. Capture its unit name, active state and release path so the operator can confirm they are unchanged afterward. | Pending |
| Listening origins | CRM `127.0.0.1:5000`; Voice `127.0.0.1:8787`; independent SaaS port 3000. No conflicting listener. | Pending |
| Node runtime | `/opt/vaiket/node-v24.13.0/bin/node` reports `v24.13.0`. | Pending |
| CRM and Voice units and drop-ins | Compare effective unit files, `ExecStart`, `ExecStartPre`, users, working directory, environment file paths and restart policy with `infra/systemd/vaiket-{crm,voice}.service`. Record any local drop-in before replacing a unit. | Pending |
| Tunnel and domain routing | Existing tunnel routes `command.vaiket.in` to CRM 5000 and `voice.vaiket.in` to Voice 8787; note the active configuration path, service unit and any additional ingress rules. | Pending |
| Runtime environment files | `/etc/vaiket/crm.env` and `/etc/vaiket/voice.env` exist outside releases, are root-owned and access restricted. Compare variable **names**, public origins and disabled feature flags only. Never record values of secrets. | Pending |
| Release and state permissions | Release files are readable by both service users; `/etc/vaiket/*.env` is restricted; CRM/Voice spool directories retain their current owner, mode and contents. | Pending |
| Database and migration state | Compare live schema signatures and migration history with the reviewed CDR migration; confirm a current backup and an isolated restore. Record discrepancies without applying DDL. | Pending |
| Auth, storage, and monitoring prerequisites | Record the state of public signup, historical storage key rotation, recording recovery, alert delivery and login/session behavior. | Pending |
| Prior release compatibility | Confirm the prior CRM/Voice release can run against the planned forward database state; code rollback does not undo database migrations. | Pending |

All comparisons above require the operator's read-only production access. This local task did not access the VPS, production database, DNS or tunnel.
