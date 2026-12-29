# Starts the agent. ASCII only, and compatible with Windows PowerShell 5.1.
param([switch]$NoBrowser)
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Stop-With($text) { Write-Host ''; Write-Host $text -ForegroundColor Red; exit 1 }
function New-Bytes([int]$n) {
  $b = New-Object byte[] $n
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($b); $rng.Dispose()
  return ,$b
}
function New-Password { return ([BitConverter]::ToString((New-Bytes 24)) -replace '-', '').ToLower() }

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Stop-With 'Docker Desktop is not installed. Get it from https://www.docker.com/products/docker-desktop/, restart the PC and run this again.'
}
docker info 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Stop-With 'Docker Desktop is not running. Open it, wait until it says "Engine running", then run this again.' }

if (-not (Test-Path '.env')) {
  # A new password would not open an existing database, so never replace a lost .env silently.
  $existing = docker volume ls -q --filter 'name=^aurumdesk-agent_postgres$'
  if ($existing) { Stop-With 'The .env file is missing but a database from an earlier install exists. Restore your .env copy. See docs/TROUBLESHOOTING.md.' }
  $lines = @(
    '# Created by start.bat. Private: keep a copy somewhere safe and never share it.',
    'AGENT_PORT=4000',
    "POSTGRES_PASSWORD=$(New-Password)",
    "REDIS_PASSWORD=$(New-Password)",
    "ENCRYPTION_KEY=$([Convert]::ToBase64String((New-Bytes 32)))"
  )
  [IO.File]::WriteAllText((Join-Path (Get-Location).Path '.env'), (($lines -join "`n") + "`n"))
  Write-Host 'Created .env with new random passwords.'
}

Write-Host 'Building and starting. The first run downloads what it needs and can take several minutes.'
docker compose up -d --build --wait
if ($LASTEXITCODE -ne 0) { Stop-With 'The agent did not start. Run "docker compose logs --tail 50" in this folder to see why.' }

$portLine = Get-Content '.env' | Where-Object { $_ -match '^AGENT_PORT=\d+' } | Select-Object -First 1
$port = if ($portLine) { $portLine.Split('=')[1].Trim() } else { '4000' }
$url = "http://localhost:$port"
Write-Host ''
Write-Host "The agent is running at $url" -ForegroundColor Green
if (-not $NoBrowser) { Start-Process $url }
