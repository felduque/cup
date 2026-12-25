#!/bin/sh
# Run from a fresh git archive, never from the developer checkout.
set -eu
umask 077
test ! -e .git && test -f .runtime-archive || exit 2
test ! -L .local && test ! -L .local/docker || exit 2
unset DOCKER_CONTEXT DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH COMPOSE_FILE COMPOSE_PROFILES
for sock in "$HOME/.docker/run/docker.sock" /var/run/docker.sock; do
  if [ -S "$sock" ]; then export DOCKER_HOST="unix://$sock"; break; fi
done
: "${DOCKER_HOST:?Local Docker socket required}"
case "${1:-}" in
  init)
    test ! -e .runtime-project && test ! -e .local/docker/keys || exit 2
    test "$(df -k . | awk 'END{print $4}')" -gt 2097152 || exit 2
    test -f .local/docker/seccomp.json
    sh infra/scripts/prepare-browser.sh
    mkdir -p .local/docker/store
    chmod 711 .local/docker/store
    node -e 'const fs=require("node:fs"),hex=()=>require("node:crypto").randomBytes(32).toString("hex");
      fs.writeFileSync(".runtime-project","cup11a1-"+hex().slice(0,12)+"\n",{flag:"wx"});
      fs.writeFileSync(".local/docker/keys",[hex(),hex(),hex(),hex(),""].join("\n"),{flag:"wx"})'
    exit ;;
esac
project=$(cat .runtime-project)
printf '%s\n' "$project" | grep -Eq '^cup11a1-[0-9a-f]{12}$'
case "${RUNTIME_COPY:-source}" in
  source) export CRP_PORT=20430 RUNTIME_MAIL_PORT=20431 ;;
  restore) project="$project-restore"; export CRP_PORT=20432 RUNTIME_MAIL_PORT=20433 ;;
  *) exit 2 ;;
esac
{
  read -r POSTGRES_PASSWORD
  read -r DB_PASSWORD
  read -r DATA_KEY
  read -r BETTER_AUTH_SECRET
} < .local/docker/keys
export POSTGRES_PASSWORD DB_PASSWORD DATA_KEY BETTER_AUTH_SECRET
export APP_URL=http://127.0.0.1:$CRP_PORT SMTP_URL=smtp://mail:1025 MAIL_FROM=runtime@example.test
export CRP_STAGING_ORIGINS='' S3_BUCKET='' S3_ENDPOINT='' AWS_ACCESS_KEY_ID='' AWS_SECRET_ACCESS_KEY='' AWS_REGION=''
case "${RUNTIME_MATRIX:-A}" in
  A) workers=1; WORKER_SLOTS=1 ;;
  B) workers=1; WORKER_SLOTS=2 ;;
  C) workers=2; WORKER_SLOTS=1 ;;
  D) workers=2; WORKER_SLOTS=2 ;;
  E) workers=3; WORKER_SLOTS=1 ;;
  *) exit 2 ;;
esac
export WORKER_SLOTS
export CONCURRENCY=$((workers * WORKER_SLOTS))
compose() {
  if [ "${RUNTIME_PROFILE:-}" = staging ]; then
    test "$workers" = 1
    docker compose -p "$project" --env-file /dev/null -f compose.yaml -f compose.demo.yaml -f infra/runtime/compose.yaml -f infra/runtime/staging.yaml "$@"
    return
  fi
  docker compose -p "$project" --env-file /dev/null -f compose.yaml -f compose.demo.yaml -f infra/runtime/compose.yaml "$@"
}
case "${1:-}" in
  build)
    test "$(df -k . | awk 'END{print $4}')" -gt 2097152
    test -s apps/web/out/index.html
    test "$(docker image inspect crp-demo-api:latest --format '{{.Id}}')" = "${RUNTIME_API_ID:?}"
    test "$(docker image inspect crp-demo-browser:latest --format '{{.Id}}')" = "${RUNTIME_BROWSER_ID:?}"
    for target in browser demo; do
      name=$target
      if [ "$name" = demo ]; then name=app; fi
      docker build --network none --pull=false -f infra/runtime/Dockerfile --target "$target" -t "$project-$name:local" .
    done ;;
  check) compose --profile ops config -q ;;
  matrix)
    test "${RUNTIME_COPY:-source}" = source
    test "$(df -k . | awk 'END{print $4}')" -gt 2097152
    compose stop worker
    compose up --no-deps --pull never --no-build -d --wait browser
    compose up --no-deps --pull never --no-build -d --wait --scale "worker=$workers" worker ;;
  chat)
    docker run --rm -i --network none --pull never --read-only --cap-drop ALL \
      --security-opt no-new-privileges --tmpfs /tmp --memory 192m --cpus 0.3 \
      "$project-app:local" node --import tsx --input-type=module < infra/runtime/chat.mjs ;;
  backup)
    test "${RUNTIME_COPY:-source}" = source
    test ! -e .local/recovery
    mkdir .local/recovery
    compose stop scheduler api worker notification retention
    compose exec -T db pg_dump -U postgres -Fc crp > .local/recovery/db.dump
    compose run --rm --pull never --no-deps -T --entrypoint tar worker -C /data -cf - . > .local/recovery/evidence.tar
    test -s .local/recovery/db.dump && test -s .local/recovery/evidence.tar
    compose stop ;;
  restore)
    test "${RUNTIME_COPY:-source}" = restore
    test "$(df -k . | awk 'END{print $4}')" -gt 1835008
    test -s .local/recovery/db.dump && test -s .local/recovery/evidence.tar
    # Only import into a brand-new database and evidence volume.
    test -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$project")"
    test -z "$(docker ps -aq --filter "label=com.docker.compose.project=$project")"
    for name in app browser; do
      docker tag "${project%-restore}-$name:local" "$project-$name:local"
    done
    compose up --pull never --no-build -d --wait db
    compose exec -T db pg_restore -U postgres --exit-on-error --single-transaction -d crp < .local/recovery/db.dump
    compose run --rm --pull never --no-deps -T --entrypoint tar worker -C /data -xf - < .local/recovery/evidence.tar ;;
  start)
    test "$(df -k . | awk 'END{print $4}')" -gt 1835008
    compose up --pull never --no-build -d --wait db mail browser
    compose run --rm --pull never --no-deps migrate
    compose up --pull never --no-build -d --wait --wait-timeout 180 --scale "worker=$workers" api scheduler worker notification retention ;;
  smoke) compose exec -T worker node --import tsx --input-type=module < infra/scripts/docker-smoke.mjs ;;
  isolation)
    for role in api notification scheduler retention; do
      compose exec -T "$role" sh -c 'test ! -e /ipc/browser.sock && test ! -e /var/run/docker.sock'
    done
    compose exec -T worker node --input-type=module < infra/runtime/session.mjs ;;
  stop) compose stop ;;
  status) compose ps ;;
  crash)
    test "${RUNTIME_COPY:-source}" = source && test "${RUNTIME_MATRIX:-A}" = A || exit 2
    case "${2:-}" in
      worker|browser)
        test "$(compose ps -q "$2" | wc -l)" -eq 1
        compose kill -s SIGKILL "$2"
        compose up -d --wait --no-build --no-deps --pull never "$2" ;;
      *) exit 2 ;;
    esac ;;
  interrupt)
    case "${2:-}" in
      scheduler|worker|db|browser|notification|retention)
        compose restart -t 5 "$2" ;;
      *) exit 2 ;;
    esac ;;
  ids) compose ps -q ;;
  sql) compose exec -T db psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d crp ;;
  *) echo 'Expected init, check, build, start, status, smoke, isolation, chat, sql, ids, matrix, backup, restore, interrupt, crash or stop' >&2; exit 2 ;;
esac
