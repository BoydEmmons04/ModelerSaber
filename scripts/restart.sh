#!/usr/bin/env bash
# Rebuilds and fully restarts ModelerSaber so every code and .env change is live.
#
# Running containers keep the environment they started with, and plain
# `docker compose up -d` only recreates a container when its definition changed.
# This forces a rebuild and a recreate of every service, so edits to source,
# Dockerfiles, nginx config, and .env all take effect together.
#
# Data is preserved: database, uploaded files, TLS certificates, and the ClamAV
# virus database all live on named volumes that are left alone.
#
#   ./scripts/restart.sh                 rebuild + restart
#   ./scripts/restart.sh --clean         also delete all volumes (prompts first)
#   ./scripts/restart.sh --skip-checks   skip typechecks, go straight to build
set -euo pipefail

cd "$(dirname "$0")/.."

CLEAN=false
SKIP_CHECKS=false
for arg in "$@"; do
    case "$arg" in
        --clean)       CLEAN=true ;;
        --skip-checks) SKIP_CHECKS=true ;;
        *) echo "Unknown option: $arg"; exit 2 ;;
    esac
done

step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }

if [ ! -f .env ]; then
    echo "No .env file found. Copy .env.example to .env and fill it in first." >&2
    exit 1
fi

# ── Fail fast on type errors, before a slow image build ──────
if [ "$SKIP_CHECKS" = false ]; then
    step "Typechecking the API"
    npm run typecheck --prefix server
    step "Typechecking the web app"
    npm run typecheck --prefix web
fi

# ── Optional full wipe ───────────────────────────────────────
if [ "$CLEAN" = true ]; then
    cat >&2 <<'WARNING'

WARNING: --clean deletes the database, every uploaded asset, the TLS
         certificates, and the ClamAV virus database. ClamAV needs several
         minutes to re-download afterwards, and uploads are refused until
         it is ready.
WARNING
    read -r -p "Type DELETE to confirm: " answer
    if [ "$answer" != "DELETE" ]; then
        echo "Cancelled. Nothing was changed."
        exit 0
    fi
    step "Removing containers and volumes"
    docker compose down -v --remove-orphans
fi

# ── Rebuild and recreate everything ──────────────────────────
step "Rebuilding images"
docker compose build --pull

step "Recreating containers"
docker compose up -d --force-recreate --remove-orphans

# ── Wait for the API to answer ───────────────────────────────
step "Waiting for the API"
SITE_URL="$(grep -E '^\s*SITE_URL\s*=' .env | tail -1 | cut -d= -f2- | tr -d ' \r' || true)"
SITE_URL="${SITE_URL:-https://localhost}"

ready=false
for _ in $(seq 1 30); do
    if curl -sk --max-time 3 "$SITE_URL/api/health" 2>/dev/null | grep -q '"status"'; then
        ready=true
        break
    fi
    sleep 2
done

echo
docker compose ps
echo

if [ "$ready" = true ]; then
    printf '\033[32mReady: %s\033[0m\n' "$SITE_URL"
else
    printf '\033[33mThe API did not answer in time. Check the logs:\033[0m\n'
    echo "  docker compose logs api --tail 40"
fi

# ClamAV refuses uploads until its database is loaded, so surface that state.
if ! docker compose ps --format '{{.Service}} {{.Status}}' | grep '^clamav' | grep -q healthy; then
    printf '\n\033[33mClamAV is still starting - uploads are rejected until it reports healthy.\033[0m\n'
    echo "  docker compose logs -f clamav"
fi
