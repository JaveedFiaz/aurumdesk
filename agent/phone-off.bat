@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\phone.ps1" -Off
set code=%errorlevel%
pause
exit /b %code%
