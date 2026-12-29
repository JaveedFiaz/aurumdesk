# Turns phone access on or off through Tailscale. ASCII only, and compatible with Windows PowerShell 5.1.
param([switch]$Off)
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Stop-With($text) { Write-Host ''; Write-Host $text -ForegroundColor Red; exit 1 }
function Get-Entry($object, $name) { if ($object -and $object.PSObject.Properties[$name]) { return $object.PSObject.Properties[$name].Value } }

$tailscale = (Get-Command tailscale -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $tailscale -and $env:ProgramFiles) {
  $path = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
  if (Test-Path $path) { $tailscale = $path }
}
if (-not $tailscale) { Stop-With 'Tailscale is not installed. Get it free from https://tailscale.com/download, sign in, then run this again.' }
if (-not (Test-Path '.env')) { Stop-With 'The agent is not set up yet. Run start.bat first.' }

function Get-Json([string[]]$arguments) {
  $text = (& $tailscale @arguments 2>$null) -join "`n"
  if ($LASTEXITCODE -ne 0) { return $null }
  try { return $text | ConvertFrom-Json } catch { return $null }
}
# Keeps every other line of .env as it is.
function Set-PhoneUrl([string]$url) {
  $lines = @([IO.File]::ReadAllLines((Join-Path (Get-Location).Path '.env')) | Where-Object { $_ -notmatch '^\s*PHONE_URL\s*=' })
  if ($url) { $lines += "PHONE_URL=$url" }
  [IO.File]::WriteAllText((Join-Path (Get-Location).Path '.env'), (($lines -join "`n") + "`n"))
}
function Update-Agent {
  docker info 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { return $false }
  docker compose up -d --build --wait
  return ($LASTEXITCODE -eq 0)
}

$status = Get-Json @('status', '--json')
if (-not $status -or $status.BackendState -ne 'Running') { Stop-With 'Tailscale is not connected. Open Tailscale on this PC, sign in, then run this again.' }
$name = "$($status.Self.DNSName)".TrimEnd('.').ToLower()
if ($name -notmatch '^[a-z0-9-]+(\.[a-z0-9-]+)+\.ts\.net$') { Stop-With 'This PC has no Tailscale name yet. Turn on MagicDNS at https://login.tailscale.com/admin/dns, then run this again.' }

$portLine = Get-Content '.env' | Where-Object { $_ -match '^AGENT_PORT=\d+' } | Select-Object -First 1
$port = if ($portLine) { $portLine.Split('=')[1].Trim() } else { '4000' }

# What Tailscale shares at the address now: 'none', 'agent', or 'other' for something this script did not set up.
function Get-Shared($serve) {
  $handlers = Get-Entry (Get-Entry (Get-Entry $serve 'Web') "${name}:443") 'Handlers'
  if (-not $handlers) { if (Get-Entry (Get-Entry $serve 'TCP') '443') { return 'other' } else { return 'none' } }
  $all = @($handlers.PSObject.Properties)
  if ($all.Count -eq 1 -and $all[0].Name -eq '/' -and (Get-Entry $all[0].Value 'Proxy') -match "^http://(127\.0\.0\.1|localhost):$port/?$") { return 'agent' }
  return 'other'
}

$serve = Get-Json @('serve', 'status', '--json')
if (-not $serve) { Stop-With 'Tailscale did not say what it shares now. Update Tailscale, then run this again.' }
$shared = Get-Shared $serve

if ($Off) {
  if ($shared -eq 'agent') {
    & $tailscale serve --https=443 off
    if ($LASTEXITCODE -ne 0) { Stop-With 'Tailscale could not stop sharing. Phone access is STILL ON. Disconnect Tailscale on this PC to close it at once.' }
  }
  Set-PhoneUrl ''
  if (-not (Update-Agent)) { Write-Host 'The agent is not running, so the change applies when you next run start.bat.' }
  Write-Host ''
  Write-Host 'Phone access is off.' -ForegroundColor Green
  exit 0
}

if ($shared -eq 'other') { Stop-With 'Tailscale already shares something else from this PC at the same address. Nothing was changed. See "tailscale serve status".' }
if (Get-Entry (Get-Entry $serve 'AllowFunnel') "${name}:443") { Stop-With 'Tailscale Funnel is on for this PC, which would make the agent public. Run "tailscale funnel reset", then run this again.' }

if ($shared -eq 'none') {
  Write-Host 'Sharing the agent with your own Tailscale devices. If a link appears below, open it, allow HTTPS, and come back.'
  & $tailscale serve --bg --yes $port
  # Tailscale can end without an error and without sharing, for example while HTTPS is not allowed yet.
  if ((Get-Shared (Get-Json @('serve', 'status', '--json'))) -ne 'agent') { Stop-With 'Tailscale did not start sharing. Follow what it says above, then run this again.' }
}
Set-PhoneUrl "https://$name"
if (-not (Update-Agent)) { Stop-With 'The agent did not start. Open Docker Desktop, wait until it says "Engine running", then run this again.' }

Write-Host ''
Write-Host "Phone access is on: https://$name" -ForegroundColor Green
Write-Host 'On your phone: install Tailscale, sign in with the same account, switch it on, then open that address.'
