# Reports whether this PC can run the agent, and which speech model fits. Changes nothing.
# ASCII only, and compatible with Windows PowerShell 5.1.
$ErrorActionPreference = 'Continue'
$onWindows = $env:OS -eq 'Windows_NT'

function Find-Version($exe, $arguments) {
  if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { return $null }
  $text = (& $exe $arguments 2>&1 | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { return $null }
  return ($text -split "`n")[0].Trim()
}
function Show-Line($name, $value) { Write-Host ('{0,-10} {1}' -f $name, $value) }

$ramGb = 0; $cpu = 'unknown'; $cores = [Environment]::ProcessorCount; $os = 'unknown'; $gpus = @()
if ($onWindows) {
  $system = Get-CimInstance Win32_OperatingSystem
  $os = "$($system.Caption) build $($system.BuildNumber)"
  $ramGb = [math]::Round($system.TotalVisibleMemorySize / 1MB)
  $cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name.Trim()
  $gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })
} else {
  $os = "$([Environment]::OSVersion.VersionString) (this script is meant for Windows)"
}
$vramGb = 0
$nvidia = Find-Version 'nvidia-smi' @('--query-gpu=memory.total', '--format=csv,noheader,nounits')
if ($nvidia -match '^\d+$') { $vramGb = [math]::Round([int]$nvidia / 1024) }
$freeGb = [math]::Round((Get-Item $PSScriptRoot).PSDrive.Free / 1GB)
$docker = Find-Version 'docker' @('--version')
$engine = $null
if ($docker) { $engine = Find-Version 'docker' @('info', '--format', '{{.ServerVersion}}') }

Write-Host 'AurumDesk Agent: PC check'
Write-Host ''
Show-Line 'Windows' $os
Show-Line 'CPU' "$cpu, $cores threads"
Show-Line 'Memory' $(if ($ramGb) { "$ramGb GB" } else { 'unknown' })
Show-Line 'Graphics' $(if ($gpus) { ($gpus -join ', ') + $(if ($vramGb) { " ($vramGb GB for AI)" }) } else { 'none found' })
Show-Line 'Free disk' "$freeGb GB"
Show-Line 'Docker' $(if ($engine) { "$docker, running" } elseif ($docker) { "$docker, NOT running" } else { 'NOT installed (required)' })
Show-Line 'Node.js' $(if ($v = Find-Version 'node' @('--version')) { $v } else { 'not installed (only needed for development)' })
Show-Line 'Python' $(if ($v = Find-Version 'python' @('--version')) { $v } else { 'not installed (not needed yet)' })
Show-Line 'Git' $(if ($v = Find-Version 'git' @('--version')) { $v } else { 'not installed (needed for updates)' })
Write-Host ''

$problems = @()
if (-not $docker) { $problems += 'Install Docker Desktop: https://www.docker.com/products/docker-desktop/' }
elseif (-not $engine) { $problems += 'Open Docker Desktop and wait for "Engine running".' }
if ($ramGb -and $ramGb -lt 8) { $problems += 'Less than 8 GB of memory: Docker Desktop will be slow.' }
if ($freeGb -lt 15) { $problems += 'Free at least 15 GB of disk space.' }
if ($problems) { Write-Host 'To fix:'; $problems | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow } }
else { Write-Host 'This PC is ready to run the agent.' -ForegroundColor Green }

# A starting point only. Phase 4 measures real speed on this PC before choosing.
$speech = if ($vramGb -ge 6) { 'large-v3-turbo on the graphics card' }
  elseif ($ramGb -ge 16 -and $cores -ge 8) { 'small on the CPU' }
  elseif ($ramGb -ge 8) { 'base on the CPU, or a cloud service' }
  else { 'a cloud service' }
Write-Host "Likely speech recognition choice for Phase 4: $speech"
