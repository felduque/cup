# Back up and restore an isolated installation

For a stopped local demo, securely snapshot `.local/` as a unit, including generated keys. Never copy a live PostgreSQL data directory. Restore to an empty directory with the same PostgreSQL major version, run the local launcher and check history and artifact access.

Docker data lives in named volumes, **not** the native launcher's `.local/pg`. Keep database backups, matching `evidence` snapshots, and a separate protected key backup. Do not restore `ipc`; it holds only a transient socket. For an isolated Compose installation with producers stopped, use the following from the project root with an existing private backup directory and a new filename:

```sh
umask 077
docker compose --env-file "$CRP_ENV" -f compose.yaml exec -T db pg_dump -U postgres -d crp -Fc > "$BACKUP_DIR/crp.dump"
```

To restore into a **new, empty** project, initialize only its `db` with the correct keys and role, then run `docker compose --env-file "$CRP_ENV" -f compose.yaml -p crp-restore exec -T db pg_restore -U postgres -d crp --single-transaction --exit-on-error < "$BACKUP_DIR/crp.dump"`. Keep the destination isolated until verified.

For managed installations, pause producers and workers, drain outstanding jobs, then use matching PostgreSQL client tools with separately provisioned, restricted service credentials. Use a new private backup directory.

```sh
umask 077
pg_dump --format=custom --file=crp.dump "$SOURCE_DSN"
pg_restore --list crp.dump
pg_restore --single-transaction --no-owner --dbname="$EMPTY_RESTORE_DSN" crp.dump
```

Only restore into a **new, empty, isolated database**. Snapshot evidence storage at the same boundary and retain an encrypted, separately protected recovery copy of keys and deployment configuration. Encrypt backups, apply deletion policies, verify checksums and test recovery. During restore block outbound jobs and alerts. Check migration version, account access, tenant boundaries, counts, a private artifact and scheduled times before switching over. These operations have not been run against any external database.
