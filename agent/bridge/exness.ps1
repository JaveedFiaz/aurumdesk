# The part of exness-on.bat that runs. The agent fills in the address, the key and the program when it is downloaded.
# ASCII only, and compatible with Windows PowerShell 5.1.
$ErrorActionPreference = 'Continue'
$env:AURUM_URL = '__URL__'
$env:AURUM_TOKEN = '__TOKEN__'
$program = @'
__PROGRAM__
'@

function Find-Python {
  foreach ($c in @(@('py', '-3'), @('python'))) {
    if (-not (Get-Command $c[0] -ErrorAction SilentlyContinue)) { continue }
    $rest = @($c | Select-Object -Skip 1)
    # The Windows package of MetaTrader exists for 64-bit Python 3.9 to 3.14.
    $path = & $c[0] @rest -c 'import sys; print(sys.executable if sys.maxsize > 2**32 and (3, 9) <= sys.version_info[:2] <= (3, 14) else str())' 2>$null
    if ($LASTEXITCODE -eq 0 -and $path) { return ([string]$path).Trim() }
  }
  return $null
}
function Stop-With($text) { Write-Host ''; Write-Host $text -ForegroundColor Red; exit 1 }

Write-Host 'AurumDesk: MetaTrader 5 for your agent' -ForegroundColor Green
Write-Host 'It sends prices to your agent, carries out its orders on your Exness DEMO account, and keeps a daily backup.'
Write-Host 'It stops at a real account and never asks for your password.'
$folder = Join-Path $env:LOCALAPPDATA 'AurumDesk'
New-Item -ItemType Directory -Force -Path $folder | Out-Null

$python = Find-Python
if (-not $python) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Stop-With 'Install Python 3.13 (64-bit) from https://www.python.org/downloads/ and run this file again.' }
  $answer = Read-Host 'This needs Python, which is free. Install it now? (y/n)'
  if ($answer -notmatch '^[yY]') { Stop-With 'Nothing was installed.' }
  winget install --exact --id Python.Python.3.13 --scope user --accept-package-agreements --accept-source-agreements
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $python = Find-Python
  if (-not $python) { Stop-With 'Python is installed. Close this window and run this file again.' }
}
$own = Join-Path $folder 'python\Scripts\python.exe'
if (-not (Test-Path $own)) {
  Write-Host 'Preparing. This happens once.'
  & $python -m venv (Join-Path $folder 'python')
}
& $own -c 'import MetaTrader5' 2>$null
if ($LASTEXITCODE -ne 0) {
  & $own -m pip install --quiet --disable-pip-version-check 'MetaTrader5==5.0.6231'
  if ($LASTEXITCODE -ne 0) { Stop-With 'The MetaTrader package could not be installed. Check the internet and run this file again.' }
}
# With several MetaTrader 5 on one PC, the one from Exness is used.
if (-not $env:MT5_PATH) {
  $exness = Get-ChildItem -Path $env:ProgramFiles -Directory -Filter '*EXNESS*' -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName 'terminal64.exe' } | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($exness) { $env:MT5_PATH = $exness }
}
$file = Join-Path $folder 'exness_prices.py'
[IO.File]::WriteAllText($file, $program)
& $own $file
