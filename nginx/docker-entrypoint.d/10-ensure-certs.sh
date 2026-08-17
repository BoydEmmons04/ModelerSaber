#!/bin/sh
# Point /etc/nginx/certs/live at the Let's Encrypt cert for SITE_HOSTNAME.
# If no real cert exists yet, mint a self-signed one so nginx can boot and
# serve the ACME challenge that produces the real one.
set -e

LE_DIR="/etc/letsencrypt/live/${SITE_HOSTNAME}"
TARGET="/etc/nginx/certs/live"

mkdir -p /etc/nginx/certs

if [ -f "${LE_DIR}/fullchain.pem" ] && [ -f "${LE_DIR}/privkey.pem" ]; then
    rm -rf "$TARGET"
    ln -s "$LE_DIR" "$TARGET"
    echo "nginx: using Let's Encrypt certificate for ${SITE_HOSTNAME}"
else
    rm -rf "$TARGET"
    mkdir -p "$TARGET"
    openssl req -x509 -nodes -newkey rsa:2048 -days 365 \
        -keyout "${TARGET}/privkey.pem" \
        -out "${TARGET}/fullchain.pem" \
        -subj "/CN=${SITE_HOSTNAME:-localhost}" >/dev/null 2>&1
    chmod 600 "${TARGET}/privkey.pem"
    echo "nginx: no Let's Encrypt cert found, generated a self-signed placeholder."
    echo "nginx: run ./scripts/init-tls.sh to obtain a trusted certificate."
fi

# Renewed certificates are written in place by the certbot container; nginx
# only picks them up on reload, so reload on a slow cadence.
(
    while true; do
        sleep 43200
        nginx -s reload 2>/dev/null || true
    done
) &
