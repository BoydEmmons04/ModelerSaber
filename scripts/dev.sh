#!/usr/bin/env bash
# Starts ModelerSaber with frontend hot reloading at https://localhost.
#
# nginx serves the SPA from a live Vite dev server instead of the bundle baked
# into its image, so edits under web/src appear immediately — no rebuild. Because
# it is the same origin as normal, Discord login, uploads, and the admin panel
# keep working while you edit.
#
# The API, database, and scanner run exactly as in production; server code is
# not hot-reloaded. Your data is untouched.
#
#   ./scripts/dev.sh          start hot reloading
#   ./scripts/dev.sh --stop   return to the production build
#   ./scripts/dev.sh --logs   start, then follow Vite's output
set -euo pipefail

cd "$(dirname "$0")/.."

COMPOSE=(-f docker-compose.yml -f docker-compose.dev.yml)
STOP=false
LOGS=false
for arg in "$@"; do
    case "$arg" in
        --stop) STOP=true ;;
        --logs) LOGS=true ;;
        *) echo "Unknown option: $arg"; exit 2 ;;
    esac
done

step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }

if [ "$STOP" = true ]; then
    step "Stopping the dev server and restoring the production stack"
    docker compose "${COMPOSE[@]}" stop web-dev || true
    docker compose "${COMPOSE[@]}" rm -f web-dev || true
    docker compose up -d --build --force-recreate nginx
    printf '\n\033[32mBack on the production build: https://localhost\033[0m\n'
    exit 0
fi

if [ ! -f .env ]; then
    echo "No .env file found. Copy .env.example to .env and fill it in first." >&2
    exit 1
fi

step "Starting the stack with frontend hot reloading"
docker compose "${COMPOSE[@]}" up -d --build

step "Waiting for Vite (first run installs dependencies, ~30-60s)"
ready=false
for _ in $(seq 1 90); do
    if curl -sk --max-time 3 https://localhost/ 2>/dev/null | grep -q '/@vite/client'; then
        ready=true
        break
    fi
    sleep 2
done

echo
if [ "$ready" = true ]; then
    printf '\033[32mHot reloading is live: https://localhost\033[0m\n'
    printf '\033[32mEdit anything under web/src and the browser updates itself.\033[0m\n'
    printf '\n\033[90mBack to the production build when you are done:\n  ./scripts/dev.sh --stop\033[0m\n'
else
    printf '\033[33mVite did not come up in time. Check its output:\033[0m\n'
    echo "  docker compose -f docker-compose.yml -f docker-compose.dev.yml logs web-dev --tail 40"
    exit 1
fi

if [ "$LOGS" = true ]; then
    echo
    docker compose "${COMPOSE[@]}" logs -f web-dev
fi
