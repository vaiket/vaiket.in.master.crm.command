# Milestone 04 disaster recovery: isolated local rehearsal

Date: 2026-12-27. Scope: disposable loopback PostgreSQL 18 databases and synthetic customer data only. No production database, Tigris bucket, VPS, or customer record was read or changed for this rehearsal.

## Verified result

`npm run test:backup-restore` applied the 26 repository migrations to a disposable source database, inserted the synthetic Customer 360 fixture, created a custom-format `pg_dump` archive, listed the archive, restored it into a second disposable database, compared counts, and checked a joined lead → business → call → recording → conversation → message relationship and content fingerprint. Both disposable databases and the temporary archive were removed by the test runner.

| Observation | Local result |
| --- | ---: |
| Auth users, profiles, leads, businesses, conversations, calls, recordings | `1|1|1|1|1|1|1` before and after |
| Joined synthetic customer relationship | 1 row before and after |
| Joined content fingerprint | matched |
| Archive size | 297,527 bytes |
| `pg_dump` elapsed time | 664 ms |
| `pg_restore` elapsed time | 1,675 ms |

These are measured local operation times for a small fixture, not production RTO or RPO. The full command took about 27.7 seconds including migration setup, fixture creation, checks, and cleanup. There were no writes after the synthetic snapshot, so the test cannot estimate production data loss during an outage.

## Unverified recovery requirements

The production database has known schema drift and no migration ledger; the local archive does not reproduce it. No encrypted live database backup, decryption test, independent object-storage copy, Tigris recording restoration, or recording SHA-256 comparison was performed. The backup recipient, independent destination, retention policy, and recovery operator remain to be established. A production recovery target and rollback decision require a representative restored copy and a timed rehearsal with the database and recording objects together.

**Recovery status: NO-GO.** The local test supports the tool chain and synthetic relationship integrity only. See [Milestone 03 backup procedures](../infra/backup/README.md) for the existing proposal.
