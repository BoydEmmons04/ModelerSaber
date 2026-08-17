# ── Stage 1: build the React SPA ────────────────────────────
FROM node:22-alpine AS webbuild
WORKDIR /build

COPY web/package.json web/package-lock.json* ./
RUN npm install
COPY web/index.html web/tsconfig.json web/tsconfig.node.json web/vite.config.ts ./
COPY web/src ./src
RUN npm run build

# ── Stage 2: nginx serving the SPA + proxying the API ───────
FROM nginx:1.27-alpine

RUN apk add --no-cache openssl

# The stock default site would collide with our default_server block.
RUN rm -f /etc/nginx/conf.d/default.conf

COPY --from=webbuild /build/dist /usr/share/nginx/html
COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY nginx/security-headers.conf /etc/nginx/security-headers.conf
COPY nginx/templates/ /etc/nginx/templates/
COPY nginx/docker-entrypoint.d/ /docker-entrypoint.d/
RUN chmod +x /docker-entrypoint.d/*.sh

EXPOSE 80 443
