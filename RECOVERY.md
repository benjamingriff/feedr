# Feedr release recovery

Pause further releases while investigating. Record UTC time, the active Railway deployment and commit, the last good commit and the affected iOS build and update. Keep credentials, request contents and crash reports out of tickets.

## Check the API

Railway's deploy check uses `/health`. For a one-off check, pass an explicit origin and optionally the full Git SHA you expect to be serving. For example, with a local API started with `RAILWAY_GIT_COMMIT_SHA=$(git rev-parse HEAD)`:

```sh
node scripts/check-health.mjs http://127.0.0.1:4100 "$(git rev-parse HEAD)"
```

The command sends one unauthenticated GET with a five-second deadline and refuses redirects. A 200 requires a Postgres query through the API pool within 1.5 seconds. A 503 means the query failed or timed out. A missing [Railway commit SHA](https://docs.railway.com/variables/reference) appears as unknown and fails an expected revision check. Older APIs may always return 200. This checks neither sign-in nor storage and sets up no ongoing alerts.

In Railway's API application logs, look for repeated 5xx responses or rising `ms` by `route`, `revision` and `phone`. Check for `MCP tool failed` separately since MCP errors can travel over HTTP 200. Compare with the previous deployment. Confirm the target environment and get approval before changing a live service, database or channel.

## Railway and Postgres

1. If the new deployment never became active, check the previous one first. For `migration_failed`, check `error` and the preceding log for a failed filename. For connection errors such as `ECONNREFUSED`, verify Postgres availability and the API's database reference. For a five-character SQLSTATE, check the failing statement in that migration. Startup runs migrations before listening.
2. Compare `SELECT name, applied_at FROM schema_migrations ORDER BY name;` with `apps/api/migrations` at both commits. Each file commits separately. Earlier files can remain applied after a failure. Reproduce against a disposable copy of the previous schema and data. Preserve applied files and ledger entries. Fix forward with a new migration for committed changes. A failing file must itself be able to run before later files can help.
3. If the current schema still supports the previous API and that API supports installed phones, select the previous good API deployment in Railway → Deployments → ⋯ → [Rollback](https://docs.railway.com/deployments/deployment-actions). Check the restored variables, including any rotated credentials. This restores the image and configuration only. If incompatible or outside retention, ship a compatible fix through main. Reconcile main before the next deploy.
4. For suspected data loss, stop writes and preserve current data first. Locate the last successful **Back up the database** run before the incident. Restore its encrypted artifact to an **empty isolated database** using the private key on a trusted machine. Compare data and account for writes since the backup before considering a cutover. Photo objects are separate. Never restore over the live database.

```sh
set -o pipefail
gh run download "$RUN_ID" --name "feedr-db-$RUN_ID"
age -d -i ~/.config/feedr/backup-key.txt feedr.dump.age | pg_restore --exit-on-error --no-owner -d "${RESTORE_DATABASE_URL:?set an isolated restore target}"
```

Recheck the active revision and readiness. Confirm the failing operation recovers and the error rate returns to normal.

## iPhone

- Match the TestFlight version and build number to the EAS iOS build, its Git commit, channel and runtime fingerprint. New clients send `phone` as `build/embedded` or `build/update-uuid` on API requests. Treat this as a client hint. Find the iOS update ID in EAS and record its group and commit. The latest release tag alone cannot identify what's running.
- For a bad over-the-air update, check which branch the production channel points to. From `apps/mobile`, run [`npx eas-cli@latest update:rollback`](https://docs.expo.dev/eas-update/rollbacks/) and select the affected branch and runtime. Republish the last good compatible group or revert to the embedded update if safe for every affected build. Check persisted data and API compatibility first.
- For a native fault, use a known-good compatible TestFlight build or ship a corrected build via **Release** with the build option. An update cannot replace native code. Check existing builds and submission status before retrying a failed workflow.
- Relaunch online to fetch the correction, then close and reopen to apply it. Confirm the new `phone` value and retry the failing action. Offline devices may lag. Network failures log locally only. Check TestFlight crash feedback for shared reports. There is no automatic JavaScript crash collection.
