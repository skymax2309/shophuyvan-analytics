@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-chrome-cdp.ps1"
endlocal
