<#
.SYNOPSIS
    Starts ModelerSaber with frontend hot reloading at https://localhost.

.DESCRIPTION
    nginx serves the SPA from a live Vite dev server instead of the bundle baked
    into its image, so edits under web/src appear in the browser immediately —
    no rebuild, no restart. Because it is the same origin as normal, your Discord
    login, uploads, and the admin panel keep working while you edit.

    The API, database, and scanner run exactly as in production; this does not
    hot-reload server code. Your data is untouched.

.PARAMETER Stop
    Return to the normal production stack (rebuilds the static bundle).

.PARAMETER Logs
    Follow the Vite dev server output after starting.

.EXAMPLE
    .\scripts\dev.ps1
.EXAMPLE
    .\scripts\dev.ps1 -Stop
#>
[CmdletBinding()]
param(
    [switch]$Stop,
    [switch]$Logs
)

# Not 'Stop': PowerShell 5.1 turns native stderr into terminating errors, and
# docker reports ordinary progress there.
$ErrorActionPreference = 'Continue'
Set-Location (Join-Path $PSScriptRoot '..')

$compose = @('-f', 'docker-compose.yml', '-f', 'docker-compose.dev.yml')

if ($Stop) {
    Write-Host ""
    Write-Host "==> Stopping the dev server and restoring the production stack" -ForegroundColor Cyan
    docker compose @compose stop web-dev
    docker compose @compose rm -f web-dev
    docker compose up -d --build --force-recreate nginx
    if ($LASTEXITCODE -ne 0) { Write-Host "Failed to restore the production stack." -ForegroundColor Red; exit 1 }
    Write-Host ""
    Write-Host "Back on the production build: https://localhost" -ForegroundColor Green
    exit 0
}

if (-not (Test-Path '.env')) {
    Write-Host "No .env file found. Copy .env.example to .env and fill it in first." -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "==> Starting the stack with frontend hot reloading" -ForegroundColor Cyan
docker compose @compose up -d --build
if ($LASTEXITCODE -ne 0) { Write-Host "Startup failed." -ForegroundColor Red; exit 1 }

# The first run installs node_modules inside the container, which takes a while.
Write-Host ""
Write-Host "==> Waiting for Vite (first run installs dependencies, ~30-60s)" -ForegroundColor Cyan
$ready = $false
foreach ($attempt in 1..90) {
    $body = (curl.exe -sk --max-time 3 "https://localhost/" 2>$null)
    if ($body -match '/@vite/client') { $ready = $true; break }
    Start-Sleep -Seconds 2
}

Write-Host ""
if ($ready) {
    Write-Host "Hot reloading is live: https://localhost" -ForegroundColor Green
    Write-Host "Edit anything under web\src and the browser updates itself." -ForegroundColor Green
    Write-Host ""
    Write-Host "Back to the production build when you are done:" -ForegroundColor DarkGray
    Write-Host "  .\scripts\dev.ps1 -Stop" -ForegroundColor DarkGray
} else {
    Write-Host "Vite did not come up in time. Check its output:" -ForegroundColor Yellow
    Write-Host "  docker compose -f docker-compose.yml -f docker-compose.dev.yml logs web-dev --tail 40"
    exit 1
}

if ($Logs) {
    Write-Host ""
    docker compose @compose logs -f web-dev
}
