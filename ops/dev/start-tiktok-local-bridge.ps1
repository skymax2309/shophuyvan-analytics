# OmiHub TikTok Seller Center Local Chrome Bridge Launcher (R39 Slice A -> P1 Resilience)
# Runs silently on loopback 127.0.0.1:19510 (Rule 23: no popup console window, no mouse/keyboard capture).
param(
  [int]$Port = 19510,
  [string]$ProfilesRoot = "E:\ShopHuyVan\runtime\browser-profiles\tiktok",
  [string]$ProtectedSecretPath = "E:\ShopHuyVan\runtime\secrets\tiktok-catalog-bridge-secret.dpapi",
  [string]$LogsDir = "",
  [int]$PollIntervalMs = 20000,
  [switch]$DisableRemotePoller,
  [switch]$InstallAutoStart,
  [switch]$UninstallAutoStart,
  [switch]$InstallWatchdog,
  [switch]$UninstallWatchdog,
  [switch]$Stop,
  [switch]$Status,
  [switch]$Restart,
  [switch]$StoreProtectedSecretFromStdin
)

$ErrorActionPreference = 'Stop'

$activeModes = @($Stop, $Status, $Restart, $StoreProtectedSecretFromStdin, $InstallAutoStart, $UninstallAutoStart, $InstallWatchdog, $UninstallWatchdog | Where-Object { $_ }).Count
if ($activeModes -gt 1) {
  Write-Error "Specify at most one action switch (-Stop, -Status, -Restart, -InstallAutoStart, -UninstallAutoStart, -InstallWatchdog, -UninstallWatchdog, or -StoreProtectedSecretFromStdin)."
  exit 1
}

if ($Port -eq 19422 -or $Port -lt 1024 -or $Port -gt 65535) {
  Write-Error "Invalid loopback port $Port (19422 is reserved for existing Chrome session)."
  exit 1
}

$startupDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
$startupVbs = Join-Path $startupDir "OmiHub-TikTok-Local-Bridge.vbs"

if ($UninstallAutoStart) {
  if (Test-Path -LiteralPath $startupVbs) {
    Remove-Item -LiteralPath $startupVbs -Force
  }
  Write-Output "TIKTOK_LOCAL_BRIDGE_AUTOSTART=REMOVED path=$startupVbs"
  exit 0
}

if ($InstallAutoStart) {
  if (-not (Test-Path -LiteralPath $startupDir)) {
    New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
  }
  $resolvedSelf = [System.IO.Path]::GetFullPath($PSCommandPath)
  $psExePath = if ($env:SystemRoot) { Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe" } else { "powershell.exe" }
  $argTokens = [System.Collections.Generic.List[string]]::new()
  [void]$argTokens.Add("-Port $Port")
  if (-not [string]::IsNullOrWhiteSpace($ProfilesRoot)) { [void]$argTokens.Add("-ProfilesRoot `"$ProfilesRoot`"") }
  if (-not [string]::IsNullOrWhiteSpace($ProtectedSecretPath)) { [void]$argTokens.Add("-ProtectedSecretPath `"$ProtectedSecretPath`"") }
  if (-not [string]::IsNullOrWhiteSpace($LogsDir)) { [void]$argTokens.Add("-LogsDir `"$LogsDir`"") }
  [void]$argTokens.Add("-PollIntervalMs $PollIntervalMs")
  if ($DisableRemotePoller) { [void]$argTokens.Add("-DisableRemotePoller") }
  $forwardedArgs = [string]::Join(' ', $argTokens)
  $cmdInner = "`"$psExePath`" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$resolvedSelf`" $forwardedArgs"
  $escapedCmd = $cmdInner.Replace('"', '""')
  $vbsBody = "Set sh = CreateObject(`"WScript.Shell`")`r`nsh.Run `"$escapedCmd`", 0, False`r`n"
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($startupVbs, $vbsBody, $utf8NoBom)
  Write-Output "TIKTOK_LOCAL_BRIDGE_AUTOSTART=INSTALLED path=$startupVbs"
  exit 0
}

if ($StoreProtectedSecretFromStdin) {
  if ([string]::IsNullOrWhiteSpace($ProtectedSecretPath)) {
    Write-Error "ProtectedSecretPath cannot be empty when storing a protected secret."
    exit 1
  }
  $resolvedSecretPath = [System.IO.Path]::GetFullPath($ProtectedSecretPath)
  $secretDir = Split-Path -Parent $resolvedSecretPath
  $tmpSecretPath = $null
  $memory = New-Object System.IO.MemoryStream
  $rawBytes = $null
  $plainBytes = $null
  $protectedBytes = $null
  $secretText = $null
  try {
    if ([Console]::IsInputRedirected) {
      $stdinStream = [Console]::OpenStandardInput()
      $stdinStream.CopyTo($memory)
      $rawBytes = $memory.ToArray()
    }
    if (-not $rawBytes -or $rawBytes.Length -eq 0) {
      $pipeItems = @($input)
      if ($pipeItems.Count -gt 0) {
        $pipeText = ($pipeItems -join "`n")
        $rawBytes = [System.Text.Encoding]::UTF8.GetBytes($pipeText)
        $pipeText = $null
      }
    }
    if (-not $rawBytes -or $rawBytes.Length -eq 0) {
      Write-Error "Protected secret stdin input is empty."
      exit 1
    }
    $utf8Strict = New-Object System.Text.UTF8Encoding($false, $true)
    $secretText = $utf8Strict.GetString($rawBytes).TrimEnd("`r", "`n")
    if ($secretText.Length -lt 32 -or $secretText -match "[\r\n\0]") {
      Write-Error "Catalog bridge secret must be at least 32 single-line characters."
      exit 1
    }
    $plainBytes = [System.Text.Encoding]::UTF8.GetBytes($secretText)
    $secretText = $null

    Add-Type -AssemblyName System.Security
    $protectedBytes = [System.Security.Cryptography.ProtectedData]::Protect(
      $plainBytes,
      $null,
      [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )

    if ($secretDir -and -not (Test-Path -LiteralPath $secretDir)) {
      New-Item -ItemType Directory -Path $secretDir -Force | Out-Null
    }
    $tmpSecretPath = "$resolvedSecretPath.tmp.$([System.Diagnostics.Process]::GetCurrentProcess().Id).$([Guid]::NewGuid().ToString('N'))"
    [System.IO.File]::WriteAllBytes($tmpSecretPath, $protectedBytes)
    Move-Item -LiteralPath $tmpSecretPath -Destination $resolvedSecretPath -Force
    $tmpSecretPath = $null

    $icacls = Get-Command icacls.exe -ErrorAction SilentlyContinue
    if ($icacls) {
      $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
      if ($secretDir -and (Test-Path -LiteralPath $secretDir)) {
        try { & $icacls.Source $secretDir /inheritance:r /grant:r "${identity}:(OI)(CI)(F)" | Out-Null } catch {}
      }
      try { & $icacls.Source $resolvedSecretPath /inheritance:r /grant:r "${identity}:(F)" | Out-Null } catch {}
    }

    Write-Output "TIKTOK_CATALOG_SECRET_PROTECTED=STORED path=$resolvedSecretPath"
    exit 0
  } finally {
    if ($rawBytes) { [Array]::Clear($rawBytes, 0, $rawBytes.Length) }
    if ($plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }
    if ($protectedBytes) { [Array]::Clear($protectedBytes, 0, $protectedBytes.Length) }
    $secretText = $null
    $memory.SetLength(0)
    $memory.Dispose()
    if ($tmpSecretPath -and (Test-Path -LiteralPath $tmpSecretPath)) {
      Remove-Item -LiteralPath $tmpSecretPath -Force -ErrorAction SilentlyContinue
    }
  }
}

$analyticsRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$projectRoot = "E:\ShopHuyVan"
$effectiveLogsDir = if ([string]::IsNullOrWhiteSpace($LogsDir)) {
  Join-Path $projectRoot "runtime\logs"
} else {
  [System.IO.Path]::GetFullPath($LogsDir)
}
$filePrefix = if ($Port -eq 19510) { "tiktok-local-launcher" } else { "tiktok-local-launcher-$Port" }
$watchdogTaskName = if ($Port -eq 19510) { "OmiHub-TikTok-Local-Bridge-Watchdog" } else { "OmiHub-TikTok-Local-Bridge-Watchdog-$Port" }
$watchdogVbs = Join-Path $effectiveLogsDir "$filePrefix-watchdog.vbs"
$pidFile = Join-Path $effectiveLogsDir "$filePrefix.pid"
$logFile = Join-Path $effectiveLogsDir "$filePrefix.log"
$errLogFile = Join-Path $effectiveLogsDir "$filePrefix.err.log"
$launcherScript = Join-Path $analyticsRoot "services\app\src\modules\channels\tiktok\tiktok-local-launcher.mjs"
$healthUrl = "http://127.0.0.1:$Port/health"

function Build-BridgeHiddenCommandLine([string]$ScriptPath) {
  $psExePath = if ($env:SystemRoot) { Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe" } else { "powershell.exe" }
  $argTokens = [System.Collections.Generic.List[string]]::new()
  [void]$argTokens.Add("-Port $Port")
  if (-not [string]::IsNullOrWhiteSpace($ProfilesRoot)) { [void]$argTokens.Add("-ProfilesRoot `"$ProfilesRoot`"") }
  if (-not [string]::IsNullOrWhiteSpace($ProtectedSecretPath)) { [void]$argTokens.Add("-ProtectedSecretPath `"$ProtectedSecretPath`"") }
  if (-not [string]::IsNullOrWhiteSpace($LogsDir)) { [void]$argTokens.Add("-LogsDir `"$LogsDir`"") }
  [void]$argTokens.Add("-PollIntervalMs $PollIntervalMs")
  if ($DisableRemotePoller) { [void]$argTokens.Add("-DisableRemotePoller") }
  $forwardedArgs = [string]::Join(' ', $argTokens)
  return "`"$psExePath`" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ScriptPath`" $forwardedArgs"
}

if ($UninstallWatchdog) {
  $removedTask = $false
  try {
    if (Get-Command Unregister-ScheduledTask -ErrorAction SilentlyContinue) {
      $existingTask = Get-ScheduledTask -TaskName $watchdogTaskName -ErrorAction SilentlyContinue
      if ($existingTask) {
        Unregister-ScheduledTask -TaskName $watchdogTaskName -Confirm:$false -ErrorAction Stop
        $removedTask = $true
      }
    }
  } catch {}
  if (-not $removedTask) {
    $null = & schtasks.exe /Delete /TN "$watchdogTaskName" /F 2>$null
  }
  if (Test-Path -LiteralPath $watchdogVbs) {
    Remove-Item -LiteralPath $watchdogVbs -Force -ErrorAction SilentlyContinue
  }
  Write-Output "TIKTOK_LOCAL_BRIDGE_WATCHDOG=REMOVED taskName=$watchdogTaskName"
  exit 0
}

if ($InstallWatchdog) {
  if (-not (Test-Path -LiteralPath $effectiveLogsDir)) {
    New-Item -ItemType Directory -Path $effectiveLogsDir -Force | Out-Null
  }
  $resolvedSelf = [System.IO.Path]::GetFullPath($PSCommandPath)
  $cmdInner = Build-BridgeHiddenCommandLine $resolvedSelf
  $escapedCmd = $cmdInner.Replace('"', '""')
  $vbsBody = "Set sh = CreateObject(`"WScript.Shell`")`r`nsh.Run `"$escapedCmd`", 0, False`r`n"
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($watchdogVbs, $vbsBody, $utf8NoBom)

  $wscriptExe = if ($env:SystemRoot) { Join-Path $env:SystemRoot "System32\wscript.exe" } else { "wscript.exe" }
  $registered = $false
  if (Get-Command Register-ScheduledTask -ErrorAction SilentlyContinue) {
    try {
      $action = New-ScheduledTaskAction -Execute $wscriptExe -Argument "//B //Nologo `"$watchdogVbs`""
      $trigger = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
      $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
      $principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
      $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
      Register-ScheduledTask -TaskName $watchdogTaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
      $registered = $true
    } catch {
      $registered = $false
    }
  }
  if (-not $registered) {
    $trArg = "`"$wscriptExe`" //B //Nologo `"$watchdogVbs`""
    $schRes = & schtasks.exe /Create /TN "$watchdogTaskName" /SC MINUTE /MO 5 /TR $trArg /F 2>&1
    if ($LASTEXITCODE -ne 0) {
      Write-Error "Failed to register watchdog Scheduled Task '$watchdogTaskName': $schRes"
      exit 1
    }
  }
  Write-Output "TIKTOK_LOCAL_BRIDGE_WATCHDOG=INSTALLED taskName=$watchdogTaskName vbs=$watchdogVbs"
  exit 0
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

function Format-Win32Arg([string]$Arg) {
  if ($null -eq $Arg -or $Arg -eq '') { return '""' }
  if ($Arg -notmatch '[\s"]') { return $Arg }
  $escaped = [regex]::Replace($Arg, '(\\*)"', '$1$1\"')
  $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
  return '"' + $escaped + '"'
}

function Get-BridgeHealth() {
  try {
    $res = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 2 -ErrorAction Stop
    if ($res -and $res.ok -and $res.data -and $res.data.service -eq 'omihub-tiktok-local-launcher') {
      return $res
    }
  } catch {
    # Bridge not reachable or not ready.
  }
  return $null
}

function Get-PidFromFile([string]$PathToPid) {
  if (-not (Test-Path -LiteralPath $PathToPid)) { return 0 }
  $pidText = Get-Content -LiteralPath $PathToPid -Raw -ErrorAction SilentlyContinue
  $parsedPid = 0
  if ($pidText -and [int]::TryParse($pidText.Trim(), [ref]$parsedPid) -and $parsedPid -gt 0) {
    return $parsedPid
  }
  return 0
}

function Test-IsBridgeNodeProcess([int]$ProcessId, [int]$TargetPort) {
  if ($ProcessId -le 0) { return $false }
  $proc = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if (-not $proc -or $proc.ProcessName -ne 'node') { return $false }
  try {
    $cim = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction Stop
    if (-not $cim -or $cim.Name -ine 'node.exe') { return $false }
    $cmd = [string]$cim.CommandLine
    if ([string]::IsNullOrWhiteSpace($cmd)) { return $false }
    if ($cmd -notmatch 'tiktok-local-launcher\.mjs') { return $false }
    if ($cmd -match '--port(?:=|\s+)"?(\d+)"?') {
      return ([int]$Matches[1] -eq $TargetPort)
    }
    return ($TargetPort -eq 19510)
  } catch {
    return $false
  }
}

function Stop-BridgeInstance() {
  $candidatePids = New-Object System.Collections.Generic.HashSet[int]
  $filePid = Get-PidFromFile $pidFile
  if ($filePid -gt 0) { $null = $candidatePids.Add($filePid) }

  $health = Get-BridgeHealth
  if ($health -and $health.data -and $null -ne $health.data.pid) {
    $healthPid = 0
    if ([int]::TryParse([string]$health.data.pid, [ref]$healthPid) -and $healthPid -gt 0) {
      $null = $candidatePids.Add($healthPid)
    }
  }

  foreach ($candPid in $candidatePids) {
    if (Test-IsBridgeNodeProcess -ProcessId $candPid -TargetPort $Port) {
      Stop-Process -Id $candPid -Force -ErrorAction SilentlyContinue
      for ($w = 0; $w -lt 50; $w++) {
        if (-not (Get-Process -Id $candPid -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 100
      }
    }
  }

  if (Test-Path -LiteralPath $pidFile) {
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  }

  if ($health) {
    for ($w = 0; $w -lt 30; $w++) {
      if (-not (Get-BridgeHealth)) { break }
      Start-Sleep -Milliseconds 100
    }
  }
}

if ($Status) {
  $health = Get-BridgeHealth
  $filePid = Get-PidFromFile $pidFile
  $healthPid = 0
  if ($health -and $health.data -and $null -ne $health.data.pid) {
    [void][int]::TryParse([string]$health.data.pid, [ref]$healthPid)
  }
  $effectivePid = if ($healthPid -gt 0) { $healthPid } elseif ($filePid -gt 0) { $filePid } else { 0 }
  $pidAlive = if ($effectivePid -gt 0) { Test-IsBridgeNodeProcess -ProcessId $effectivePid -TargetPort $Port } else { $false }
  $isRunning = ($null -ne $health)
  $statusObj = [ordered]@{
    status = if ($isRunning) { 'RUNNING' } else { 'STOPPED' }
    marker = if ($isRunning) { 'TIKTOK_LOCAL_BRIDGE_STATUS=RUNNING' } else { 'TIKTOK_LOCAL_BRIDGE_STATUS=STOPPED' }
    port = $Port
    pid = if ($isRunning -or $pidAlive) { $effectivePid } else { 0 }
    pidAlive = $pidAlive
    loopbackOnly = if ($health -and $null -ne $health.data.loopbackOnly) { [bool]$health.data.loopbackOnly } else { $true }
    catalogCollectorConfigured = if ($health -and $null -ne $health.data.catalogCollectorConfigured) { [bool]$health.data.catalogCollectorConfigured } else { $false }
    secretSource = if ($health -and $health.data.secretSource) { [string]$health.data.secretSource } else { 'none' }
    healthUrl = $healthUrl
    pidFile = $pidFile
  }
  Write-Output ($statusObj | ConvertTo-Json -Compress)
  exit 0
}

if ($Stop) {
  Stop-BridgeInstance
  Write-Output "TIKTOK_LOCAL_BRIDGE_STATUS=STOPPED port=$Port"
  exit 0
}

if ($Restart) {
  Stop-BridgeInstance
} else {
  $existing = Get-BridgeHealth
  if ($existing) {
    $existingPid = if ($existing.data -and $null -ne $existing.data.pid) { [string]$existing.data.pid } else { [string](Get-PidFromFile $pidFile) }
    Write-Output "TIKTOK_LOCAL_BRIDGE_STATUS=ALREADY_RUNNING port=$Port pid=$existingPid"
    exit 0
  }

  $existingPidFromFile = Get-PidFromFile $pidFile
  if ($existingPidFromFile -gt 0) {
    if (Test-IsBridgeNodeProcess -ProcessId $existingPidFromFile -TargetPort $Port) {
      for ($w = 0; $w -lt 8; $w++) {
        Start-Sleep -Milliseconds 250
        $late = Get-BridgeHealth
        if ($late) {
          Write-Output "TIKTOK_LOCAL_BRIDGE_STATUS=ALREADY_RUNNING port=$Port pid=$existingPidFromFile"
          exit 0
        }
      }
      Stop-BridgeInstance
    } else {
      Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    }
  } elseif (Test-Path -LiteralPath $pidFile) {
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  }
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

if (-not (Test-Path -LiteralPath $effectiveLogsDir)) {
  New-Item -ItemType Directory -Path $effectiveLogsDir -Force | Out-Null
}

Rotate-LogIfLarge $logFile
Rotate-LogIfLarge $errLogFile

$argsList = @(
  $launcherScript,
  "--host", "127.0.0.1",
  "--port", "$Port",
  "--profiles-root", $ProfilesRoot,
  "--log-file", $logFile,
  "--err-log-file", $errLogFile
)

if (-not $DisableRemotePoller) {
  $clampedPollMs = [Math]::Max(5000, [Math]::Min(300000, $PollIntervalMs))
  $argsList += @("--enable-remote-poller", "--poll-interval-ms", "$clampedPollMs")
}

if ([string]::IsNullOrWhiteSpace($ProtectedSecretPath)) {
  $argsList += "--no-default-dpapi"
} else {
  $argsList += @("--secret-dpapi-path", ([System.IO.Path]::GetFullPath($ProtectedSecretPath)))
}

$quotedArgs = @($argsList | ForEach-Object { Format-Win32Arg $_ })
$commandLine = (Format-Win32Arg $nodeCmd.Source) + " " + ($quotedArgs -join " ")

$spawnedPid = 0
$usedFallback = $false
try {
  $startupInfo = New-CimInstance -ClassName Win32_ProcessStartup -Namespace root/cimv2 -ClientOnly -Property @{
    ShowWindow = [uint16]0
  } -ErrorAction Stop
  $createRes = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = $commandLine
    CurrentDirectory = $analyticsRoot
    ProcessStartupInformation = $startupInfo
  } -ErrorAction Stop
  if ($createRes -and $createRes.ReturnValue -eq 0 -and [int]$createRes.ProcessId -gt 0) {
    $spawnedPid = [int]$createRes.ProcessId
  } else {
    $usedFallback = $true
  }
} catch {
  $usedFallback = $true
}

if ($usedFallback -or $spawnedPid -le 0) {
  $proc = Start-Process -FilePath $nodeCmd.Source `
    -ArgumentList $quotedArgs `
    -WorkingDirectory $analyticsRoot `
    -WindowStyle Hidden `
    -PassThru
  $spawnedPid = [int]$proc.Id
}

Set-Content -LiteralPath $pidFile -Value $spawnedPid -Encoding ASCII

$ready = $false
$readyHealth = $null
for ($i = 0; $i -lt 32; $i++) {
  Start-Sleep -Milliseconds 250
  $h = Get-BridgeHealth
  if ($h) {
    $ready = $true
    $readyHealth = $h
    break
  }
  if (-not (Get-Process -Id $spawnedPid -ErrorAction SilentlyContinue)) {
    break
  }
}

if (-not $ready) {
  if (Test-IsBridgeNodeProcess -ProcessId $spawnedPid -TargetPort $Port) {
    Stop-Process -Id $spawnedPid -Force -ErrorAction SilentlyContinue
  }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  $errText = if (Test-Path -LiteralPath $errLogFile) { (Get-Content -LiteralPath $errLogFile -Tail 20) -join [Environment]::NewLine } else { "" }
  Write-Error "Local bridge failed to answer $healthUrl within 8s. $errText"
  exit 1
}

$secretSrc = if ($readyHealth -and $readyHealth.data -and $readyHealth.data.secretSource) { [string]$readyHealth.data.secretSource } else { 'none' }
Write-Output "TIKTOK_LOCAL_BRIDGE_STATUS=STARTED port=$Port pid=$spawnedPid secretSource=$secretSrc"
