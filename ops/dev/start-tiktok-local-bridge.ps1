# OmiHub TikTok Seller Center Local Chrome Bridge Launcher (R39 Slice A)
# Runs silently on loopback 127.0.0.1:19510 (Rule 23: no popup console window, no mouse/keyboard capture).
param(
  [int]$Port = 19510,
  [string]$ProfilesRoot = "E:\ShopHuyVan\runtime\browser-profiles\tiktok",
  [switch]$Stop
)

$ErrorActionPreference = 'Stop'

if ($Port -eq 19422 -or $Port -lt 1024 -or $Port -gt 65535) {
  Write-Error "Invalid loopback port $Port (19422 is reserved for existing Chrome session)."
  exit 1
}

$analyticsRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$projectRoot = "E:\ShopHuyVan"
$logsDir = Join-Path $projectRoot "runtime\logs"
$pidFile = Join-Path $logsDir "tiktok-local-launcher.pid"
$logFile = Join-Path $logsDir "tiktok-local-launcher.log"
$errLogFile = Join-Path $logsDir "tiktok-local-launcher.err.log"
$launcherScript = Join-Path $analyticsRoot "services\app\src\modules\channels\tiktok\tiktok-local-launcher.mjs"

if (-not (Test-Path -LiteralPath $logsDir)) {
  New-Item -ItemType Directory -Path $logsDir -Force | Out-Null
}

function Rotate-LogIfLarge([string]$PathToLog) {
  if (Test-Path -LiteralPath $PathToLog) {
    $info = Get-Item -LiteralPath $PathToLog -ErrorAction SilentlyContinue
    if ($info -and $info.Length -gt 10485760) {
      $archiveDir = Join-Path $projectRoot "runtime\archives\logs"
      New-Item -ItemType Directory -Path $archiveDir -Force | Out-Null
      $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
      Move-Item -LiteralPath $PathToLog -Destination (Join-Path $archiveDir ("$(Split-Path -Leaf $PathToLog).$stamp.bak")) -Force
    }
  }
}

if ($Stop) {
  if (Test-Path -LiteralPath $pidFile) {
    $pidText = (Get-Content -LiteralPath $pidFile -Raw -ErrorAction SilentlyContinue)
    $parsedPid = 0
    if ($pidText -and [int]::TryParse($pidText.Trim(), [ref]$parsedPid)) {
      $proc = Get-Process -Id $parsedPid -ErrorAction SilentlyContinue
      if ($proc -and $proc.ProcessName -eq 'node') {
        Stop-Process -Id $parsedPid -Force -ErrorAction SilentlyContinue
      }
    }
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  }
  Write-Output "TIKTOK_LOCAL_BRIDGE_STATUS=STOPPED port=$Port"
  exit 0
}

$healthUrl = "http://127.0.0.1:$Port/health"
try {
  $existing = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 2 -ErrorAction Stop
  if ($existing -and $existing.ok) {
    Write-Output "TIKTOK_LOCAL_BRIDGE_STATUS=ALREADY_RUNNING port=$Port"
    exit 0
  }
} catch {
  # Not currently running; proceed to spawn silently below.
}

if (-not (Test-Path -LiteralPath $launcherScript)) {
  Write-Error "Launcher script missing: $launcherScript"
  exit 1
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error "Node.js binary not found in PATH."
  exit 1
}

Rotate-LogIfLarge $logFile
Rotate-LogIfLarge $errLogFile

$argsList = @(
  "`"$launcherScript`"",
  "--host", "127.0.0.1",
  "--port", "$Port",
  "--profiles-root", "`"$ProfilesRoot`""
)

$proc = Start-Process -FilePath $nodeCmd.Source `
  -ArgumentList $argsList `
  -WorkingDirectory $analyticsRoot `
  -WindowStyle Hidden `
  -RedirectStandardOutput $logFile `
  -RedirectStandardError $errLogFile `
  -PassThru

Set-Content -LiteralPath $pidFile -Value $proc.Id -Encoding ASCII

$ready = $false
for ($i = 0; $i -lt 32; $i++) {
  Start-Sleep -Milliseconds 250
  try {
    $h = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 1 -ErrorAction Stop
    if ($h -and $h.ok) {
      $ready = $true
      break
    }
  } catch {
    # Wait until ready
  }
}

if (-not $ready) {
  $errText = if (Test-Path -LiteralPath $errLogFile) { (Get-Content -LiteralPath $errLogFile -Tail 20) -join [Environment]::NewLine } else { "" }
  Write-Error "Local bridge failed to answer $healthUrl within 8s. $errText"
  exit 1
}

Write-Output "TIKTOK_LOCAL_BRIDGE_STATUS=STARTED port=$Port pid=$($proc.Id)"
