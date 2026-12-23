# Rollback decision

On a failed health check, migration, isolation test or synthetic canary, keep ingress disabled and stop dispatch. Save sanitized diagnostics. If schemas are backward compatible, restore the previously validated service and browser images together and keep the data volumes. Verify `/ready`, login, history, evidence access and one controlled run before resuming schedules.

If a schema is incompatible, do not improvise reverse SQL. Restore the matched database, keys and evidence into new isolated storage using [the restore procedure](backup-restore.md). Reconcile activity since the snapshot before switching traffic; get explicit approval for any data loss. Keep the original volumes untouched. The first rollout needs a known-good restore point even if no previous release exists.
