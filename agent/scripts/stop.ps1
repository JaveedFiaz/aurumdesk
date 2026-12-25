# Stops the agent. All data is kept.
Set-Location (Split-Path $PSScriptRoot -Parent)
docker compose stop
if ($LASTEXITCODE -eq 0) { Write-Host 'The agent is stopped. Your data is kept. Run start.bat to start it again.' }
exit $LASTEXITCODE
