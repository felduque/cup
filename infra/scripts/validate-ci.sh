#!/bin/sh
# Deterministic CI contract shared by normal CI and manual S9 validation.
# Uses only local, disposable fixtures and never loads deployment dotenv files.
set -eu

usage() {
  echo "Usage: sh infra/scripts/validate-ci.sh [static|ci|docker-smoke|integration|multimotor-e2e|concurrency|sustained-load|database-growth|full-validation]" >&2
  exit 2
}

[ "$#" -le 1 ] || usage
mode=${1-}
case "$mode" in
  static|ci|docker-smoke|integration|multimotor-e2e|concurrency|sustained-load|database-growth|full-validation) ;;
  *) usage ;;
esac

cd "$(dirname "$0")/../.."
umask 077
RESULTS=ci-results
mkdir -p "$RESULTS"
RUNTIME_DIR=""
SAMPLER_PID=""

unset DOCKER_CONTEXT DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH COMPOSE_FILE COMPOSE_PROFILES
for sock in "$HOME/.docker/run/docker.sock" /var/run/docker.sock; do
  if [ -S "$sock" ]; then export DOCKER_HOST="unix://$sock"; break; fi
done

mark() {
  printf '{"step":"%s","status":"%s","at":"%s"}\n' "$2" "$3" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$1"
}

record_static() { mark "$RESULTS/static.jsonl" "static" "$1"; }
record_ci() { mark "$RESULTS/ci.jsonl" "ci" "$1"; }
record_docker_smoke() { mark "$RESULTS/docker-smoke.jsonl" "docker-smoke" "$1"; }
record_integration() { mark "$RESULTS/integration.jsonl" "integration" "$1"; }
record_multimotor_e2e() { mark "$RESULTS/multimotor-e2e.jsonl" "multimotor-e2e" "$1"; }
record_sustained_load() { mark "$RESULTS/sustained-load.jsonl" "sustained-load" "$1"; }
record_database_growth() { mark "$RESULTS/database-growth.jsonl" "database-growth" "$1"; }
record_runtime() { mark "$RESULTS/runtime-flow.jsonl" "runtime-flow" "$1"; }
record_crash() { mark "$RESULTS/crash.jsonl" "crash" "$1"; }
record_full() { mark "$RESULTS/full-validation.jsonl" "full-validation" "$1"; }

record_concurrency() {
  case "$1" in
    A1) mark "$RESULTS/concurrency-A1.jsonl" "A1" "$2" ;;
    B2) mark "$RESULTS/concurrency-B2.jsonl" "B2" "$2" ;;
    C2) mark "$RESULTS/concurrency-C2.jsonl" "C2" "$2" ;;
    *) usage ;;
  esac
}

cleanup() {
  status=$?
  if [ -n "${SAMPLER_PID:-}" ]; then
    kill "$SAMPLER_PID" >/dev/null 2>&1 || true
  fi
  if [ -n "${RUNTIME_DIR:-}" ] && [ -f "$RUNTIME_DIR/.runtime-archive" ]; then
    ( cd "$RUNTIME_DIR" && sh infra/runtime/local.sh stop ) >/dev/null 2>&1 || true
  fi
  exit "$status"
}
trap cleanup EXIT

ensure_web() {
  if [ ! -s apps/web/out/index.html ]; then
    NEXT_TELEMETRY_DISABLED=1 npm run build
  fi
}

run_static() {
  record_static start
  sh -n infra/scripts/validate-ci.sh
  node --test tests/ci-validation.test.mjs
  record_static pass
}

run_ci() {
  record_ci start
  npm run lint
  npm run typecheck
  CRP_TEST_PG_PORT=55489 npm test
  CRP_TEST_PG_PORT=55489 node --test tests/*.test.mjs
  NEXT_TELEMETRY_DISABLED=1 npm run build
  CRP_TEST_PG_PORT=55489 npm run integration
  CRP_TEST_PG_PORT=55489 npm run test:tls
  CRP_TEST_PG_PORT=55489 node_modules/.bin/tsx --test tests/e2e.ts
  record_ci pass
}

run_integration() {
  record_integration start
  CRP_TEST_PG_PORT=55489 npm run integration
  record_integration pass
}

run_multimotor_e2e() {
  record_multimotor_e2e start
  ensure_web
  CRP_TEST_PG_PORT=55489 node_modules/.bin/tsx --test --test-concurrency=1 tests/monitor-console.ts tests/engine-e2e.ts
  record_multimotor_e2e pass
}

run_docker_smoke() {
  record_docker_smoke start
  prepare_runtime
  record_docker_smoke pass
}

prepare_runtime() {
  if [ -n "${RUNTIME_DIR:-}" ] && [ -f "$RUNTIME_DIR/.runtime-archive" ]; then
    return 0
  fi
  : "${DOCKER_HOST:?Local Docker socket required}"
  test "$(df -k . | awk 'END{print $4}')" -gt 6291456
  RUNTIME_DIR=$(mktemp -d "${TMPDIR:-/tmp}/crp-ci-runtime.XXXXXX")
  git archive HEAD | tar -xf - -C "$RUNTIME_DIR"
  ln -s "$PWD/node_modules" "$RUNTIME_DIR/node_modules"
  : > "$RUNTIME_DIR/.runtime-archive"
  (
    cd "$RUNTIME_DIR"
    sh infra/scripts/prepare-browser.sh
    sh infra/runtime/local.sh init
    sh infra/runtime/local.sh check
    project=$(cat .runtime-project)
    docker pull postgres:18-alpine
    docker pull axllent/mailpit:v1.35.1
    docker build --no-cache -f infra/docker/Dockerfile --target browser -t "$project-browser:local" .
    docker build --no-cache -f infra/docker/Dockerfile --target demo -t "$project-app:local" .
    sh infra/runtime/local.sh start
    sh infra/runtime/local.sh smoke
    sh infra/runtime/local.sh isolation
  )
  ( cd "$RUNTIME_DIR" && node --import tsx tests/runtime-flow.ts ) >> "$RESULTS/runtime-flow.jsonl"
  record_runtime prepared
}

run_matrix_cell() {
  label=$1
  matrix=$2
  lanes=$3
  case "$label" in
    A1) target="$RESULTS/concurrency-A1.jsonl" ;;
    B2) target="$RESULTS/concurrency-B2.jsonl" ;;
    C2) target="$RESULTS/concurrency-C2.jsonl" ;;
    *) usage ;;
  esac
  record_concurrency "$label" start
  ( cd "$RUNTIME_DIR" && RUNTIME_MATRIX="$matrix" sh infra/runtime/local.sh matrix )
  ( cd "$RUNTIME_DIR" && node infra/runtime/sample.mjs burst 35 3 > "$label-samples.jsonl" ) &
  sampler=$!
  SAMPLER_PID=$sampler
  ( cd "$RUNTIME_DIR" && node --import tsx tests/runtime-load.ts burst "$lanes" > "$label.jsonl" )
  wait "$sampler"
  SAMPLER_PID=""
  ( cd "$RUNTIME_DIR" && node infra/runtime/report.mjs "$label" ) >> "$target"
  record_concurrency "$label" pass
}

run_concurrency() {
  prepare_runtime
  run_matrix_cell A1 A 1
  run_matrix_cell B2 B 2
  run_matrix_cell C2 C 2
  ( cd "$RUNTIME_DIR" && RUNTIME_MATRIX=A sh infra/runtime/local.sh matrix )
}

run_sustained_load() {
  prepare_runtime
  record_sustained_load start
  ( cd "$RUNTIME_DIR" && RUNTIME_MATRIX=A sh infra/runtime/local.sh matrix )
  ( cd "$RUNTIME_DIR" && node infra/runtime/sample.mjs soak 3620 15 > soak-samples.jsonl ) &
  sampler=$!
  SAMPLER_PID=$sampler
  ( cd "$RUNTIME_DIR" && CUP_SOAK_MINUTES=60 node --import tsx tests/runtime-load.ts soak 1 ) >> "$RESULTS/sustained-load.jsonl"
  wait "$sampler"
  SAMPLER_PID=""
  ( cd "$RUNTIME_DIR" && node infra/runtime/sample.mjs cooldown 60 10 > cooldown-samples.jsonl )
  record_sustained_load pass
}

run_database_growth() {
  record_database_growth start
  CUP_GROWTH=isolated CRP_TEST_PG_PORT=55489 node --import tsx --test --test-reporter=spec tests/runtime-growth.ts
  record_database_growth pass
}

run_crash() {
  prepare_runtime
  record_crash start
  ( cd "$RUNTIME_DIR" && RUNTIME_MATRIX=A sh infra/runtime/local.sh matrix )
  ( cd "$RUNTIME_DIR" && node --import tsx tests/runtime-load.ts crash 1 ) >> "$RESULTS/crash.jsonl"
  record_crash pass
}

run_full_validation() {
  record_full start
  run_ci
  run_multimotor_e2e
  run_database_growth
  run_docker_smoke
  prepare_runtime
  run_concurrency
  run_sustained_load
  run_crash
  record_full pass
}

case "$mode" in
  static) run_static ;;
  ci) run_ci ;;
  docker-smoke) run_docker_smoke ;;
  integration) run_integration ;;
  multimotor-e2e) run_multimotor_e2e ;;
  concurrency) run_concurrency ;;
  sustained-load) run_sustained_load ;;
  database-growth) run_database_growth ;;
  full-validation) run_full_validation ;;
esac
