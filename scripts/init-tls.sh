#!/usr/bin/env bash
# Obtain the initial Let's Encrypt certificate.
# Prerequisites: DNS for $SITE_HOSTNAME points at this server, ports 80/443
# are open, and `docker compose up -d nginx` is already running.
set -euo pipefail

cd "$(dirname "$0")/.."
set -a; source .env; set +a

: "${SITE_HOSTNAME:?SITE_HOSTNAME must be set in .env}"
: "${CERTBOT_EMAIL:?CERTBOT_EMAIL must be set in .env}"

echo "Requesting a certificate for ${SITE_HOSTNAME}..."
docker compose run --rm --entrypoint certbot certbot \
    certonly --webroot -w /var/www/certbot \
    -d "${SITE_HOSTNAME}" \
    --email "${CERTBOT_EMAIL}" \
    --agree-tos --no-eff-email --non-interactive

echo "Certificate issued. Restarting nginx to pick it up..."
docker compose restart nginx
echo "Done. https://${SITE_HOSTNAME} should now serve a trusted certificate."
