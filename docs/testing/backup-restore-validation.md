# Recovery drill: isolated restore and resumed monitoring

The quiescent demo snapshot restored in a second Compose project with independent database, evidence volume, mail sink and ports. **Observed:** 1.664 s backup including stops, 6.980 s import including PostgreSQL startup, 43.956 s migration and service startup. Recovery to readiness was about 51 s excluding provisioning and operator time. This is not a production RTO. Zero missing executions at the snapshot boundary; operational RPO depends on backup interval and the last usable copy.

## Procedure

Start in the private archive from [container validation](container-validation.md), after cancellation and before load. Verify no in-flight work or pending mail. Preserve the same `DATA_KEY` for sealed data and `BETTER_AUTH_SECRET` for authentication; provision the DB owner and app role credentials separately. Keep keys outside backups, logs and Git. This exercise reused private scratch keys and the local fixture control directory, not a second host.

```sh
run backup
wc -c .local/recovery/*
export RUNTIME_COPY=restore
run restore
run start
node --import tsx tests/runtime-flow.ts
for service in scheduler worker notification retention db browser; do
  run interrupt "$service"
done
run start
run smoke
node --import tsx tests/runtime-flow.ts
echo 'select kind,status,count(*) from executions group by 1,2;' | run sql
```

Backup stops writers before `pg_dump -Fc` and archiving `/data`. The restore refuses a project with existing containers or volumes. `pg_restore` imports into a fresh database in one transaction; evidence is extracted as the application user. The replayed migrations succeeded. The database archive was 60,945 bytes and evidence tar 20,480 bytes. Both contain private data.

Seven execution rows before and after: three manual passes, two failures, one cancellation and one scheduled pass. Two deliveries persisted, zero unvalidated database constraints. Fresh login, resolved incident, six owner-workspace history entries, authenticated 7,074-byte PNG and unauthenticated denial passed again after restarts. Wait for a **second** scheduled pass using the query above. The restored instance reached that state without clock manipulation; Mailpit on 20433 had zero historical sends. Then `run stop`, `unset RUNTIME_COPY`, `run start`. Do not run both copies as live monitors.

These were controlled restarts followed by explicit readiness checks, not proof of automatic recovery from every mid-transaction crash. No verification of off-site storage, key loss, byte-for-byte checksum parity, historical user sessions or point-in-time recovery.
