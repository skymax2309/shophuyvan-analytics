# Khởi chạy Chrome Profile chuyên dụng phục vụ kiểm thử E2E / CDP (Port cấu hình qua biến môi trường)
param(
  [int]$CdpPort = $(if ($env:OMIHUB_CDP_PORT) { [int]$env:OMIHUB_CDP_PORT } else { 9222 }),
  [string]$TargetUrl = $(if ($env:OMIHUB_WEB_URL) { $env:OMIHUB_WEB_URL } else { "http://localhost:3000/dashboard.html" })
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$profileDir = Join-Path $projectRoot ".chrome-profile"

$chromePaths = @(
  "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "${env:LocalAppData}\Google\Chrome\Application\chrome.exe"
)

$chromeBin = $chromePaths | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $chromeBin) {
  Write-Error "Không tìm thấy Google Chrome trên máy tính."
  exit 1
}

if (-not (Test-Path -LiteralPath $profileDir)) {
  New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
}

$argsList = @(
  "--remote-debugging-port=$CdpPort",
  "--user-data-dir=`"$profileDir`"",
  "--no-first-run",
  "--no-default-browser-check",
  $TargetUrl
)

Start-Process -FilePath $chromeBin -ArgumentList $argsList
