#!/bin/sh
set -eu
usage() {
  echo "Usage: sh infra/scripts/compose-demo.sh [up|check|status|stop|smoke] (no extra arguments)" >&2
  exit 2
}
[ "$#" -le 1 ] || usage
case "${1-up}" in
  up|check|status|stop|smoke) ;;
  *) usage ;;
esac
cd "$(dirname "$0")/../.."
umask 077
case "${1-up}" in
  up|check)
    for file in package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json \
      apps/web/package.json packages/automation-engine/package.json packages/contracts/package.json; do
      [ -r "$file" ] || { echo "Missing build input: $file. Use the complete workspace." >&2; exit 1; }
    done ;;
esac
if ! command -v docker >/dev/null && [ -x /Applications/Docker.app/Contents/Resources/bin/docker ]; then
  export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
fi
# Never use a remote context or load a deployment dotenv for the local fixture.
unset DOCKER_CONTEXT DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH COMPOSE_FILE COMPOSE_PROFILES
for socket in "$HOME/.docker/run/docker.sock" /var/run/docker.sock; do
  if [ -S "$socket" ]; then export DOCKER_HOST="unix://$socket"; break; fi
done
: "${DOCKER_HOST:?No local Docker socket found}"
export APP_URL=http://127.0.0.1:4300 CRP_PORT=4300 SMTP_URL=smtp://mail:1025 MAIL_FROM=demo@example.test
export S3_BUCKET='' S3_ENDPOINT='' AWS_ACCESS_KEY_ID='' AWS_SECRET_ACCESS_KEY='' AWS_REGION='' CRP_STAGING_ORIGINS=''
export CONCURRENCY=1 WORKER_SLOTS=1 HISTORY_DAYS=90 ERROR_DAYS=14 SUCCESS_DAYS=3
dir=.local/docker
mkdir -p "$dir/store"
# Only this fixture directory is bind-mounted. Its private parent protects keys.
if [ "${1-up}" = up ] || [ "$1" = check ]; then
  [ ! -L "$dir/store" ] || { echo 'Expected a real fixture directory' >&2; exit 1; }
  chmod 711 "$dir/store"
fi
compose() {
  docker compose --env-file /dev/null -p crp-demo -f compose.yaml -f compose.demo.yaml "$@"
}
if [ "${1:-up}" = check ]; then
  # Validation never needs real credentials.
  export DB_PASSWORD=unused DATA_KEY=unused POSTGRES_PASSWORD=unused BETTER_AUTH_SECRET=unused
  compose --profile ops config -q
  exit
fi
if [ ! -f "$dir/keys" ]; then
  if [ "${1:-up}" != up ]; then echo 'Missing demo configuration' >&2; exit 1; fi
  node -e 'require("node:fs").writeFileSync(process.argv[1],Array.from({length:4},()=>require("node:crypto").randomBytes(32).toString("hex")+"\n").join(""),{flag:"wx",mode:0o600})' "$dir/keys"
fi
{
  read -r POSTGRES_PASSWORD
  read -r DB_PASSWORD
  read -r DATA_KEY
  read -r BETTER_AUTH_SECRET
} < "$dir/keys"
export POSTGRES_PASSWORD DB_PASSWORD DATA_KEY BETTER_AUTH_SECRET
smoke() {
  curl -q -fsS --noproxy '*' --max-time 6 "$APP_URL/ready"
  compose exec -T worker node --import tsx --input-type=module < infra/scripts/docker-smoke.mjs
}
case "${1:-up}" in
  up)
    sh infra/scripts/prepare-browser.sh
    compose --profile ops config -q
    compose --profile ops build browser migrate api worker scheduler notification retention
    compose up -d --wait db mail browser
    compose run --rm --no-deps migrate
    compose up -d --no-build --wait --wait-timeout 180 api worker scheduler notification retention
    smoke
    echo "Console: $APP_URL · Test inbox: http://127.0.0.1:4323"
    ;;
  status) compose ps ;;
  stop) compose stop ;;
  smoke) smoke ;;
esac
