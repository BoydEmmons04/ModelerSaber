# ModelerSaber

A hosting site for Unity asset bundle mods. Visitors browse and download freely; uploading
requires a linked Discord account, and every submission is malware-scanned and reviewed by an
administrator before it goes live.

The catalogue is split by **platform**, because a model built for one will not load on another.

| Platform     | Format        | Categories and extensions                                                    |
| ------------ | ------------- | ---------------------------------------------------------------------------- |
| **PC**       | Unity bundle  | Sabers `.saber` · Platforms `.plat` · Avatars `.avatar` · Bloqs `.bloq` · Walls `.wall` |
| **Quest**    | Unity bundle  | Sabers `.whacker` · Bloqs `.cyoob` · Walls `.box`                            |
| **ReeSaber** | JSON preset   | Sabers `.reesaber`, `.json`                                                  |

Quest has no custom platforms or avatars and ReeSaber is sabers only, so those combinations
simply do not exist — they are absent from the UI rather than shown as empty sections.

A file whose extension belongs to a different platform or category is rejected at upload, which
is what stops a Quest `.whacker` landing in the PC catalogue. A file with no recognised extension
is accepted — the format check below already proves what it is — and the correct extension is
applied to the stored file and the download name. Where a pair accepts more than one extension
(ReeSaber takes both `.reesaber` and `.json`), the uploader's choice is preserved.

**Format validation differs by platform**, because the platforms genuinely ship different
containers:

| Platform     | Accepted containers                                                          |
| ------------ | ---------------------------------------------------------------------------- |
| **PC**       | Unity asset bundle, or zip                                                   |
| **Quest**    | Zip archive (what Qosmetics produces), or a bare Unity bundle                |
| **ReeSaber** | JSON object                                                                  |

A zip is confirmed by locating its end-of-central-directory record, not merely by the `PK` magic
bytes, so a file that just starts with `PK` is still refused. ReeSaber presets are fully parsed,
so a `.json` name cannot smuggle a binary payload. The endpoint therefore still cannot be used as
a general-purpose file host.

When a file is refused, the error names what it actually is and shows its first bytes — e.g.
*"Expected a zip archive or a Unity asset bundle, but it is an unrecognised format. It starts with
`6a 75 73 74 20 73 6f 6d ("just som")`."* — so an unexpected format is diagnosable from the
message alone.

---

**New here? Follow [GETTING-STARTED.md](GETTING-STARTED.md)** — a step-by-step checklist from a
fresh clone to an admin account signed in with Discord and a test asset published.

## Contents

- [Architecture](#architecture)
- [First-time setup](#first-time-setup)
- [Deploying](#deploying)
- [Administration](#administration)
- [Security model](#security-model)
- [Operations](#operations)
- [Local development](#local-development)

---

## Architecture

```
Internet ──► nginx (TLS, rate limits, security headers, static SPA)
               │
               ├── /api/*  ──► api        Node 22 + Express + TypeScript
               │                            │
               │                            ├──► db       PostgreSQL 16
               │                            └──► clamav   malware scanning
               │
               └── /_protected/*  ──► uploads volume (internal only)
```

| Service   | Role                                                                     |
| --------- | ------------------------------------------------------------------------ |
| `nginx`   | Only container with published ports. Terminates TLS, serves the built React SPA, proxies the API, and streams downloads. |
| `api`     | REST API, Discord OAuth, sessions, moderation, audit logging.             |
| `db`      | Users, sessions, asset metadata, audit log.                              |
| `clamav`  | Scans every uploaded file before it can be stored.                       |
| `certbot` | Renews the TLS certificate every 12 hours.                              |

Uploaded files live on the `uploads` Docker volume, never in the database. nginx mounts that
volume **read-only** and can only serve a file when the API explicitly releases it with an
`X-Accel-Redirect` header, so Node never streams hundreds of megabytes itself.

---

## First-time setup

### 1. Create the Discord application

1. Go to <https://discord.com/developers/applications> and click **New Application**.
2. Name it (e.g. `ModelerSaber`) and open it.
3. In the sidebar choose **OAuth2**.
4. Copy the **Client ID**, then click **Reset Secret** and copy the **Client Secret**.
5. Under **Redirects**, click **Add Redirect** and enter exactly:
   ```
   https://YOUR-DOMAIN/api/auth/discord/callback
   ```
   Save changes. The value must match `DISCORD_REDIRECT_URI` in `.env` character for character.
6. No bot, no privileged intents, and no scopes beyond `identify` are needed.

### 2. Find your own Discord user ID

In Discord: **Settings → Advanced → Developer Mode** on, then right-click your own name and
choose **Copy User ID**. This becomes `BOOTSTRAP_OWNER_DISCORD_ID` — the account that is
granted **owner** on its first login.

The owner is bootstrapped exactly once: after any owner exists, changing the environment
variable does nothing. The owner cannot be demoted or banned by other administrators.

### 3. Configure the environment

```bash
cp .env.example .env
```

Fill in every value. Generate the two secrets with:

```bash
openssl rand -hex 32
```

`SITE_URL`, `SITE_HOSTNAME`, and `DISCORD_REDIRECT_URI` must all agree on the same hostname.

---

## Deploying

Target: a Linux VPS (Ubuntu 22.04+) with Docker Engine and the Compose plugin installed, DNS
for your domain pointing at it, and ports 80 and 443 open.

```bash
git clone <your-repo> modelersaber && cd modelersaber
cp .env.example .env   # then edit it
```

Bring the stack up. nginx boots on a self-signed placeholder certificate so it can answer the
ACME challenge:

```bash
docker compose up -d --build
```

Then obtain a real certificate:

```bash
bash scripts/init-tls.sh
```

Visit `https://YOUR-DOMAIN`, click **Sign in with Discord**, and authorise. Your account is
promoted to owner automatically, and the **Admin** tab appears in the header.

> ClamAV downloads its virus database on first start and takes a few minutes to become ready.
> Uploads are **rejected** until it responds — this is deliberate: a file is never accepted
> unscanned. Watch progress with `docker compose logs -f clamav`.

### Importing from ModelSaber

The **Dev** tab imports every model belonging to a Discord account directly into this site,
attributed to that same account. Enter the Discord ID, hit **Preview** to see what would be
imported without fetching a single file, then start it.

The job runs in the background and the page polls it, because a full catalogue takes minutes:

- **Requests upstream are serialized and spaced** (`MODELSABER_MIN_INTERVAL_MS`, default 600 ms),
  through one global queue — no matter what else is running, ModelSaber sees one request at a
  time. A bulk import is exactly the workload that would otherwise look like an attack.
- **429 and 503 back off exponentially**, honouring `Retry-After` when sent, up to
  `MODELSABER_MAX_RETRIES`.
- **Re-runs are cheap.** Imported assets record their upstream id, so a repeat run skips what it
  already has instead of re-downloading it.
- Only one import may run at a time, and a running job can be cancelled between models.

Each model goes through the normal ingest path — format validation, malware scan, duplicate
rejection — and covers (1080×1080 upstream) are rescaled to 512×512 automatically. Models
predating Discord linking carry `discordid: "-1"` upstream and cannot be matched.

#### Command-line equivalent

`scripts/fetch-modelsaber.mjs` downloads the same content to disk instead, for inspection or
archival — the asset files, their covers, and a manifest of the metadata:

```bash
node scripts/fetch-modelsaber.mjs 576139238094012417 --dry-run
```

```bash
node scripts/fetch-modelsaber.mjs 576139238094012417
```

Output lands in `modelsaber-import/<discordId>/` as `files/`, `covers/`, and `manifest.json`.
Options: `--type saber|avatar|platform|bloq|all`, `--limit n`, `--out <dir>`, `--force`.

Already-downloaded files are skipped, so an interrupted run is resumed by repeating the command.
Requests go one at a time with a pause between them — ModelSaber is a community site, not a CDN.

If the API ever returns records belonging to a different account (an unrecognised filter is
ignored server-side rather than erroring), the script **aborts** instead of downloading the entire
catalogue.

The manifest maps each record onto this site's scheme, so it can drive an import:

```json
{
  "name": "Beatleader Sabers", "author": "JKLegacyCrafter",
  "discordId": "576139238094012417", "hashMd5": "00faec1b93ca…",
  "platform": "pc", "category": "sabers",
  "bundleFile": "files/Beatleader Sabers.saber", "coverFile": "covers/1667086623.png"
}
```

Covers come back at 1080×1080, which the upload pipeline rescales to 512×512 automatically, and
the `.saber` files validate as Unity asset bundles — so seeding them in via the Dev tab works
without any conversion. Note that models predating Discord linking carry `discordid: "-1"` and
cannot be found this way.

> These models belong to whoever made them. Pulling your own back is uncontroversial; republishing
> someone else's is theirs to agree to.

### Developer tools

Setting `DEV_TOOLS_ENABLED=true` adds a **Dev** tab to the admin area that can publish an asset
under any Discord ID, for populating a local catalogue with realistic authorship. If no account
with that ID exists a placeholder is created; should that person ever sign in for real, they claim
the same account and inherit the uploads.

Seeded assets go through the identical pipeline as a normal upload — same format validation,
malware scan, duplicate rejection, and cover normalisation. There is deliberately no code path
that skips it. Every use is recorded in the audit log as `dev.asset_seeded`, naming both the
admin who did it and the identity it was attributed to.

> This is impersonation, so it is fenced structurally rather than by convention: the API
> **refuses to start** if `DEV_TOOLS_ENABLED` is true while `SITE_URL` is anything other than
> localhost, and the routes are not mounted at all when it is off. `NODE_ENV` is deliberately not
> the guard, since this project runs with `NODE_ENV=production` locally too.

### Frontend hot reloading

For UI work, skip the rebuild cycle entirely:

```powershell
.\scripts\dev.ps1
```

```bash
./scripts/dev.sh
```

nginx then serves the SPA from a live Vite dev server instead of the bundle baked into its image.
Edits under `web/src` appear in the browser immediately. Because it is still **the same origin**
(`https://localhost`), your Discord session, uploads, and the admin panel keep working while you
edit — which a standalone dev server on another port cannot do, since the session cookie is
`Secure` + `__Host-` prefixed and CSRF checks the request origin.

The API, database, and scanner run exactly as in production; **server code is not hot-reloaded**
— use the restart script for that. Your data is untouched either way.

Return to the production build when you are done:

```powershell
.\scripts\dev.ps1 -Stop
```

> Dev mode relaxes the CSP to allow Vite's inline Fast Refresh preamble, `eval` in the HMR
> runtime, and the HMR websocket, and drops HSTS. Those concessions live only in
> `nginx/dev/security-headers.conf` and never reach production.

### Applying changes

Use the restart script. It typechecks first, rebuilds every image, and **force-recreates** every
container, so edits to source, Dockerfiles, nginx config, and `.env` all take effect together:

```powershell
.\scripts\restart.ps1
```

```bash
./scripts/restart.sh
```

Your data is preserved — database, uploaded files, certificates, and the ClamAV virus database
live on named volumes that are left alone. Database migrations run automatically on API start.

To wipe everything back to an empty site (prompts for confirmation first):

```powershell
.\scripts\restart.ps1 -Clean
```

> Plain `docker compose up -d` is not enough after editing `.env`: a running container keeps the
> environment it started with, and compose only recreates a container when its definition changed.
> That is why the script passes `--force-recreate`.

---

## Administration

The **Admin** area has five tabs.

**Queue** — assets awaiting review, oldest first. For each: download the file to inspect it,
then approve, or reject with a reason shown to the uploader.

**All assets** — every asset in any state. Filter by status and category, search by title or
uploader, edit metadata, unpublish an approved asset, or delete one permanently.

**Users & roles** — every registered account with its Discord username, ID, upload count, live
session count, last login time and IP.

- **Make admin / Revoke admin** — revoking also signs that user out everywhere. You cannot
  change your own role, and nobody can change the owner's.
- **Sign out** — revokes all of that user's sessions.
- **Ban** — immediately revokes their sessions, blocks future sign-ins, and unpublishes all of
  their uploads. Unbanning restores access but leaves those uploads unpublished until an
  administrator re-approves each one.

**Live sessions** — every signed-in browser session with Discord identity, IP, user agent, sign-in
time and last activity. Refreshes every 20 seconds. Any session can be revoked individually.

**Audit log** — every recorded action with timestamp, account name, Discord ID, IP, user agent,
HTTP method and path, target, outcome, and structured detail. Filter by action, outcome,
username, or IP address.

Recorded actions include: login started / succeeded / denied / blocked-banned, logout, user
registered, owner bootstrapped, asset uploaded / rejected-at-upload / approved / rejected /
unpublished / edited / deleted / downloaded, admin granted / revoked, user banned / unbanned,
session revoked (by self, by admin, or in bulk), and server errors.

---

## Security model

**Authentication.** Discord OAuth 2.0 authorization-code flow with PKCE. The `state` value is
stored server-side and consumed atomically, so a callback cannot be replayed. The Discord access
token is revoked the moment the profile is read — it is never stored.

**Sessions.** Opaque 256-bit tokens in a `__Host-`-prefixed, `HttpOnly`, `Secure`, `SameSite=Lax`
cookie. Only the SHA-256 hash is stored, so a database leak yields no usable sessions. Sessions
expire after 14 days, or 3 days idle. Roles are read from the database on every request, so a ban
or demotion takes effect immediately rather than at next login.

**CSRF.** Every state-changing request must carry both a same-origin `Origin`/`Referer` and an
`X-CSRF-Token` header matching a per-session secret.

**Uploads.** Enforced in order: authentication → CSRF → rate limit → size limits → Unity asset
bundle header parsing → ClamAV scan of both files → SHA-256 duplicate rejection. If the scanner is
unreachable the upload is **rejected**, never accepted unscanned. Stored filenames are
server-generated UUIDs; the client's filename is only ever a display label.

**Cover images.** PNG, JPEG, WebP, and GIF are accepted at any dimensions, up to
`MAX_COVER_BYTES` (32 MB by default, sized for animated GIFs). Each cover is decoded,
auto-oriented from its EXIF flag, rescaled to a `COVER_DIMENSION` square (`COVER_FIT=cover` crops
the overflow, `contain` letterboxes onto transparency), then re-encoded to WebP with quality
stepping down from 90 until it fits its budget.

**Animated covers keep their animation.** A multi-frame GIF becomes a looping animated WebP
rather than a single frame. Animated covers get their own, larger budget
(`COVER_MAX_STORED_BYTES_ANIMATED`, 4 MB) and are capped at `COVER_MAX_FRAMES` frames, which
bounds both encode time and file size.

Decoding and re-encoding also discards EXIF, trailing payloads, and polyglot files, so what is
served back is only pixels. Input is capped at 64 megapixels so a small file cannot expand into a
huge bitmap.

**Downloads.** Only approved assets are downloadable by the public. Uploaders and administrators
may fetch their own pending files. Files are served through an `internal` nginx location that
cannot be reached directly, and stored paths are re-validated against the upload root.

**Transport and headers.** TLS 1.2/1.3 only, HSTS with preload, and a CSP with `script-src 'self'`,
`object-src 'none'`, and `frame-ancestors 'none'`.

**Rate limiting.** Two independent layers. nginx: 10 login attempts/min, 6 uploads/min,
60 downloads/min, 8 API req/s, 24 concurrent connections per IP. The API enforces its own limits
as a backstop.

**Injection.** Every query is parameterised; no user input is ever concatenated into SQL. Sort and
filter values come from fixed whitelists. React escapes all rendered text — no `dangerouslySetInnerHTML`
anywhere.

**Containers.** Only nginx publishes ports; the database, API, and scanner are unreachable from
the internet. The API runs as a non-root user with `no-new-privileges`. Secrets come from the
environment and are redacted from audit detail.

---

## Storage

Everything is stored on **your** server. An imported model is downloaded once, validated, scanned,
and written to the `uploads` Docker volume — nothing is proxied or hot-linked from ModelSaber at
download time, so the site keeps working regardless of what upstream does.

The **Storage** tab in the admin area reports where the space goes:

- asset files, covers, and any incomplete uploads, measured by walking the volume
- database size, broken down by table
- **orphaned files** — on disk but referenced by no live asset, i.e. reclaimable
- size by platform and category, largest uploaders, and largest single assets
- free space on the underlying disk

A total also appears as a stat card on every admin page. The scan is cached for 30 seconds;
**Rescan now** forces a fresh one (a 422-file volume scans in under 100 ms).

Asset files are never stored in the database — those tables hold only metadata, sessions, and the
audit log, which is why the database stays small while the volume grows.

## Operations

Check status and logs:

```bash
docker compose ps
```

```bash
docker compose logs -f api
```

Health check:

```bash
curl -f https://YOUR-DOMAIN/api/health
```

Back up the database and uploaded files:

```bash
docker compose exec -T db pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > backup-db.sql.gz
```

```bash
docker run --rm -v modelersaber_uploads:/data -v "$PWD:/out" alpine tar czf /out/backup-uploads.tar.gz -C /data .
```

Rotating `SESSION_SECRET` and restarting invalidates every session — useful if you suspect a
compromise. Banning an account or revoking its sessions is the targeted equivalent.

---

## Local development

Requires Node 22+, a PostgreSQL 16 instance, and (optionally) clamd.

```bash
cd server && npm install && npm run dev
```

```bash
cd web && npm install && npm run dev
```

The Vite dev server runs on port 5173 and proxies `/api` to the API on port 4000. Set
`NODE_ENV=development` so cookies drop the `Secure` requirement, `X_ACCEL_ENABLED=false` so the
API streams files itself, and `CLAMAV_ENABLED=false` if you are not running clamd locally.

Set `DISCORD_REDIRECT_URI=http://localhost:5173/api/auth/discord/callback` and add that same URL
to your Discord application's redirect list to test login end to end.

To iterate on the UI against the full Docker stack instead of a bare API, point the dev proxy at
nginx — it accepts the self-signed certificate:

```bash
VITE_API_TARGET=https://localhost npm run dev --prefix web
```

Generate a valid test bundle and 512x512 cover without needing a real mod:

```bash
node scripts/make-test-asset.mjs
```

```bash
cd server && npm run typecheck
```

```bash
cd web && npm run typecheck
```
