# Getting started

A checklist to take ModelerSaber from a fresh clone to a working site with an admin account
signed in via Discord. Steps 1–7 get you logged in; 8–12 exercise the rest of the features.

Everything runs locally at **https://localhost** first. Step 15 covers moving to a real domain.

---

## 1. Create the Discord application

1. Open <https://discord.com/developers/applications> → **New Application**.
2. Name it `ModelerSaber` → **Create**.
3. Sidebar → **OAuth2**.
4. Copy the **Client ID**.
5. Click **Reset Secret** → copy the **Client Secret** (shown once).
6. Under **Redirects** → **Add Redirect**, paste exactly:
   ```
   https://localhost/api/auth/discord/callback
   ```
7. **Save Changes** at the bottom. Nothing else is needed — no bot, no intents, no extra scopes.

## 2. Copy your Discord user ID

Discord app → **Settings → Advanced → Developer Mode** (on). Then right-click your own name
anywhere → **Copy User ID**. It is a long number like `210937465812345678`.

## 3. Fill in `.env`

`.env` already exists with the database password and session secret generated. Replace the three
placeholder values:

```
DISCORD_CLIENT_ID=<from step 1.4>
DISCORD_CLIENT_SECRET=<from step 1.5>
BOOTSTRAP_OWNER_DISCORD_ID=<from step 2>
```

Leave everything else as-is for local testing.

> `BOOTSTRAP_OWNER_DISCORD_ID` is applied **once**, on that account's first login. Changing it
> later does nothing once an owner exists — so nobody can hijack the owner role by editing env.

## 4. Start the stack

```bash
docker compose up -d --build
```

> **Changed something later?** Use the restart script rather than plain `docker compose up -d` —
> a running container keeps the environment it started with, and compose only recreates one when
> its definition changed. A stale `DISCORD_CLIENT_ID` is what makes Discord reject sign-in with
> *"Invalid Form Body"*.
>
> ```powershell
> .\scripts\restart.ps1
> ```
>
> It typechecks, rebuilds, and force-recreates everything while keeping your data.

## 5. Wait for the malware scanner

ClamAV downloads its virus database on first run (a few minutes). **Uploads are rejected until
it is ready** — that is deliberate, a file is never accepted unscanned.

```bash
docker compose ps
```

Wait until `clamav` shows `(healthy)`. To watch progress:

```bash
docker compose logs -f clamav
```

## 6. Open the site

Go to <https://localhost>.

Your browser will warn about the certificate — that is the self-signed placeholder used until you
have a real domain. Click **Advanced → Proceed to localhost (unsafe)**. This is expected locally
and goes away in step 13.

## 7. Sign in — you become the owner

Click **Sign in with Discord** → **Authorize**.

You land back on the site signed in, and an **Admin** link appears in the header. Your account now
has both `owner` and `admin`. The owner cannot be demoted or banned by anyone.

If sign-in fails, the reason is in the URL (`?auth_error=...`):

| Error                 | Cause                                                              |
| --------------------- | ------------------------------------------------------------------ |
| `discord_unavailable` | Client ID/secret wrong, or Discord unreachable                     |
| `expired`             | Took longer than 10 minutes, or the callback was reused            |
| `denied`              | You clicked Cancel on Discord's authorise screen                   |
| `banned`              | That account is banned                                             |

A redirect-URI mismatch shows as an error on Discord's own page before returning — recheck that
step 1.6 matches `DISCORD_REDIRECT_URI` exactly.

---

## 8. Make a test asset

You do not need a real mod to exercise the pipeline:

```bash
node scripts/make-test-asset.mjs
```

This writes a valid PC `.saber` bundle and a 512×512 PNG cover into `test-assets/`. Pass a label,
platform, and category for other combinations:

```bash
node scripts/make-test-asset.mjs test-assets my-arena pc platforms
```

```bash
node scripts/make-test-asset.mjs test-assets my-whacker quest sabers
```

```bash
node scripts/make-test-asset.mjs test-assets my-preset reesaber
```

| Platform | Categories and extensions |
| --- | --- |
| `pc` | sabers `.saber` · platforms `.plat` · avatars `.avatar` · bloqs `.bloq` · walls `.wall` |
| `quest` | sabers `.whacker` · bloqs `.cyoob` · walls `.box` |
| `reesaber` | sabers `.reesaber` (JSON preset, not a Unity bundle) |

PC files are Unity asset bundles; Quest cosmetics are zip archives; ReeSaber presets are JSON.
The generated fixtures match each, so they exercise the real validation path.

## 9. Upload it

**Upload** in the header → pick a category, title, description, tags, the `.png` as cover and the
`.bundle` as the asset → **Submit for review**.

Pick the **platform** first — the category list and accepted file type follow from it.

Covers can be any size or shape, including **animated GIFs**, which stay animated. The server
rescales to 512×512 and compresses automatically, and the form previews exactly how the crop
will land.

Deliberately worth trying, to see the guards fire:

- upload junk data as a PC or Quest bundle → rejected, naming what it actually is
- upload a `.whacker` under PC / Sabers → rejected, naming the platform it belongs in
- upload a non-JSON file as a ReeSaber preset → rejected as invalid JSON
- upload the same bundle twice → rejected as a duplicate
- upload a cover over 32 MB → rejected before the transfer starts

## 10. Approve it

**Admin → Queue**. Use **File** to download and inspect the bundle, then **Approve** (or
**Reject** with a reason the uploader will see).

## 11. Confirm it went live

Go to the category page. The asset appears in the grid — 4 across, 5 down, 20 per page — with the
uploader's Discord username, and **Download** and **Details** buttons. Both should work.

## 12. Walk the rest of the admin area

- **All assets** — edit metadata, unpublish, or delete anything.
- **Users & roles** — grant/revoke admin, ban, force sign-out. Ban a throwaway account to see its
  uploads unpublish automatically.
- **Live sessions** — your own session is listed with IP and browser; revoking it signs you out.
- **Audit log** — every action so far is here, filterable by action, outcome, username, and IP.

---

## 13. Working on the UI

For frontend changes, do not rebuild each time — start hot reloading instead:

```powershell
.\scripts\dev.ps1
```

Edits under `web\src` show up in the browser instantly at the same `https://localhost`, with your
Discord login, uploads, and admin panel all still working. Server code still needs
`.\scripts\restart.ps1`.

```powershell
.\scripts\dev.ps1 -Stop
```

returns you to the production build.

---

## 14. Seeding a local catalogue (Dev tab)

With `DEV_TOOLS_ENABLED=true` in `.env` (already set for local use), the admin area gains a **Dev**
tab that publishes an asset under any Discord ID — handy for filling a local catalogue with
realistic authorship instead of everything being yours.

Type the Discord ID, optionally a display name, tick *Approve immediately*, and upload as normal.
If no account with that ID exists, a placeholder is created; if that person later signs in for
real, they claim the same account and inherit the uploads.

Seeded assets go through the identical validation, malware scan, and cover processing as a real
upload, and each one is recorded in the audit log as `dev.asset_seeded`.

The same tab can **bulk-import from ModelSaber** by Discord ID: preview first to see the count,
then start. It runs in the background with live progress, spaces its requests upstream so it
cannot hammer ModelSaber, and skips anything already imported if you run it again.

> The API **refuses to start** if this is enabled while `SITE_URL` is anything but localhost, so
> it cannot reach a live site. Leave it `false` in production `.env` files.

---

## 15. Going to production

1. Point a domain's DNS `A` record at the server, and open ports 80 and 443.
2. In `.env`, replace `localhost` in `SITE_URL`, `SITE_HOSTNAME`, and `DISCORD_REDIRECT_URI` with
   the real hostname.
3. Add that new redirect URL to the Discord application (step 1.6). Remove the localhost one.
4. Regenerate both secrets on the real server — the ones in the local `.env` should not be reused:
   ```bash
   openssl rand -hex 32
   ```
5. Bring it up, then get a trusted certificate:
   ```bash
   docker compose up -d --build
   ```
   ```bash
   bash scripts/init-tls.sh
   ```
6. Set `CERTBOT_EMAIL` in `.env` first — Let's Encrypt requires it for expiry notices.

Renewal is automatic from then on. See [README.md](README.md) for backups, the security model,
and day-to-day operations.
