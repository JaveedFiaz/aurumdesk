@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\phone.ps1"
set code=%errorlevel%
pause
exit /b %code%
