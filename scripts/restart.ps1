<#
.SYNOPSIS
    Rebuilds and fully restarts ModelerSaber so every code and .env change is live.

.DESCRIPTION
    Running containers keep the environment they started with, and `docker compose up -d`
    only recreates a container when its definition changed. This forces a rebuild and a
    recreate of every service, so edits to source, Dockerfiles, nginx config, and .env all
    take effect together.

    Data is preserved: the database, uploaded files, TLS certificates, and the ClamAV virus
    database all live on named volumes that are left alone.

.PARAMETER Clean
    Also DELETE all volumes: database, uploaded assets, certificates, virus database.
    Wipes the site back to empty. Prompts before doing it.

.PARAMETER SkipChecks
    Skip the TypeScript typechecks and go straight to the Docker build.

.EXAMPLE
    .\scripts\restart.ps1
.EXAMPLE
    .\scripts\restart.ps1 -Clean
#>
[CmdletBinding()]
param(
    [switch]$Clean,
    [switch]$SkipChecks
)

# Deliberately NOT 'Stop'. Windows PowerShell 5.1 turns anything a native
# executable writes to stderr into an ErrorRecord, and docker reports ordinary
# build progress there — with 'Stop' the script dies on a successful build.
# Failures are detected from $LASTEXITCODE after each command instead.
$ErrorActionPreference = 'Continue'
Set-Location (Join-Path $PSScriptRoot '..')

function Write-Step($message) {
    Write-Host ""
    Write-Host "==> $message" -ForegroundColor Cyan
}

if (-not (Test-Path '.env')) {
    Write-Host "No .env file found. Copy .env.example to .env and fill it in first." -ForegroundColor Red
    exit 1
}

# ── Fail fast on type errors, before a slow image build ──────
if (-not $SkipChecks) {
    Write-Step "Typechecking the API"
    npm run typecheck --prefix server
    if ($LASTEXITCODE -ne 0) { Write-Host "API typecheck failed - not restarting." -ForegroundColor Red; exit 1 }

    Write-Step "Typechecking the web app"
    npm run typecheck --prefix web
    if ($LASTEXITCODE -ne 0) { Write-Host "Web typecheck failed - not restarting." -ForegroundColor Red; exit 1 }
}

# ── Optional full wipe ───────────────────────────────────────
if ($Clean) {
    Write-Host ""
    Write-Host "WARNING: -Clean deletes the database, every uploaded asset," -ForegroundColor Yellow
    Write-Host "         the TLS certificates, and the ClamAV virus database." -ForegroundColor Yellow
    Write-Host "         ClamAV will need several minutes to re-download afterwards," -ForegroundColor Yellow
    Write-Host "         and uploads are refused until it is ready." -ForegroundColor Yellow
    $answer = Read-Host "Type DELETE to confirm"
    if ($answer -ne 'DELETE') {
        Write-Host "Cancelled. Nothing was changed." -ForegroundColor Green
        exit 0
    }
    Write-Step "Removing containers and volumes"
    docker compose down -v --remove-orphans
}

# ── Rebuild and recreate everything ──────────────────────────
Write-Step "Rebuilding images"
docker compose build --pull
if ($LASTEXITCODE -ne 0) { Write-Host "Build failed - the running stack was left untouched." -ForegroundColor Red; exit 1 }

Write-Step "Recreating containers"
docker compose up -d --force-recreate --remove-orphans
if ($LASTEXITCODE -ne 0) { Write-Host "Startup failed." -ForegroundColor Red; exit 1 }

# ── Wait for the API to answer ───────────────────────────────
Write-Step "Waiting for the API"
$siteUrl = 'https://localhost'
foreach ($line in (Get-Content '.env')) {
    if ($line -match '^\s*SITE_URL\s*=\s*(.+?)\s*$') { $siteUrl = $Matches[1] }
}

# curl.exe rather than Invoke-WebRequest: -k works the same on Windows
# PowerShell 5.1 and PowerShell 7, where -SkipCertificateCheck does not exist.
# The certificate is self-signed until a real domain is set up.
$ready = $false
foreach ($attempt in 1..30) {
    $body = (curl.exe -sk --max-time 3 "$siteUrl/api/health" 2>$null)
    if ($body -match '"status"\s*:\s*"ok"') { $ready = $true; break }
    Start-Sleep -Seconds 2
}

Write-Host ""
docker compose ps

Write-Host ""
if ($ready) {
    Write-Host "Ready: $siteUrl" -ForegroundColor Green
} else {
    Write-Host "The API did not answer in time. Check the logs:" -ForegroundColor Yellow
    Write-Host "  docker compose logs api --tail 40"
}

# ClamAV refuses uploads until its database is loaded, so surface that state.
$clamStatus = (docker compose ps --format '{{.Service}} {{.Status}}' | Select-String '^clamav')
if ($clamStatus -and ($clamStatus -notmatch 'healthy')) {
    Write-Host ""
    Write-Host "ClamAV is still starting - uploads are rejected until it reports healthy." -ForegroundColor Yellow
    Write-Host "  docker compose logs -f clamav"
}
