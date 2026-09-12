param(
  [switch]$PreflightOnly
)

$ErrorActionPreference = 'Stop'

function Require-Path([string]$PathValue, [string]$Label) {
  if (-not (Test-Path -LiteralPath $PathValue)) {
    throw "$Label missing: $PathValue"
  }
}

function Normalize-PathValue([string]$PathValue) {
  return [System.IO.Path]::GetFullPath($PathValue).TrimEnd('\')
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$feRoot = Join-Path $repoRoot 'apps\fe'
$configPath = Join-Path $feRoot 'wrangler.jsonc'
$profilePath = Join-Path $repoRoot 'profiles.local.json'
$profileName = 'DuAn_shophuyvan-analytics'

Require-Path $repoRoot 'Repo root'
Require-Path $feRoot 'FE root'
Require-Path $configPath 'Wrangler config'
Require-Path $profilePath 'profiles.local.json'

if ($repoRoot -like 'E:\ShopHuyVan\runtime*' -or $repoRoot -like '*\deploy-staging\*') {
  throw "Refusing static FE deploy from runtime or staging snapshot path: $repoRoot"
}

$profileJson = Get-Content -LiteralPath $profilePath -Raw | ConvertFrom-Json
$profile = $profileJson.$profileName
if (-not $profile) {
  throw "Missing deploy profile '$profileName' in $profilePath"
}

$expectedRepoRoot = Normalize-PathValue ([string]$profile.project_path)
$actualRepoRoot = Normalize-PathValue $repoRoot
if ($actualRepoRoot -ne $expectedRepoRoot) {
  throw "Static FE deploy must run from the main repo only. Expected $expectedRepoRoot but script owner is $actualRepoRoot"
}

$gitTopLevel = ((& git -C $repoRoot rev-parse --show-toplevel 2>&1) | Out-String).Trim()
if ($LASTEXITCODE -ne 0) {
  throw "git rev-parse failed.`n$gitTopLevel"
}
if ((Normalize-PathValue $gitTopLevel) -ne $actualRepoRoot) {
  throw "Git top-level mismatch. Expected $actualRepoRoot but git returned $gitTopLevel"
}

$token = [string]$profile.cf_api_token
$expectedAccountId = [string]$profile.cf_account_id
if ([string]::IsNullOrWhiteSpace($token) -or [string]::IsNullOrWhiteSpace($expectedAccountId)) {
  throw "Deploy profile '$profileName' is missing cf_api_token or cf_account_id"
}

Write-Host 'Static FE deploy publishes the entire apps/fe tree.' -ForegroundColor Yellow
Write-Host 'Never deploy apps/fe from a HEAD snapshot, overlay folder, or partial asset copy.' -ForegroundColor Yellow

$assetCount = (Get-ChildItem -LiteralPath $feRoot -Recurse -File | Measure-Object).Count
Write-Host ("Asset files detected under apps/fe: {0}" -f $assetCount)

Write-Host 'Current deploy scope audit:' -ForegroundColor Cyan
$publishScopeStatusLines = @(& git -C $repoRoot status --short --untracked-files=all -- apps/fe 2>&1)
if ($LASTEXITCODE -ne 0) {
  throw "git status failed for apps/fe.`n$($publishScopeStatusLines | Out-String)"
}
$statusLines = @(& git -C $repoRoot status --short --untracked-files=all 2>&1)
if ($LASTEXITCODE -ne 0) {
  throw "git status failed for full repo.`n$($statusLines | Out-String)"
}

$publishScope = New-Object System.Collections.Generic.List[string]
$outsideScope = New-Object System.Collections.Generic.List[string]
foreach ($line in $publishScopeStatusLines) {
  if (-not [string]::IsNullOrWhiteSpace($line)) {
    $publishScope.Add($line)
  }
}
foreach ($line in $statusLines) {
  if (-not [string]::IsNullOrWhiteSpace($line)) {
    $normalizedLine = $line.Replace('/', '\')
    if ($normalizedLine -match '^\?\? ') {
      $pathValue = $normalizedLine.Substring(3).Trim()
    }
    elseif ($normalizedLine.Length -ge 4) {
      $pathValue = $normalizedLine.Substring(3).Trim()
    }
    else {
      $pathValue = $normalizedLine.Trim()
    }
    if ($pathValue -notlike 'apps\fe\*') {
      $outsideScope.Add($line)
    }
  }
}

Write-Host ("Publish scope (apps/fe) dirty files: {0}" -f $publishScope.Count)
if ($publishScope.Count) {
  $publishScope | Select-Object -First 40 | ForEach-Object { Write-Host $_ }
  if ($publishScope.Count -gt 40) {
    Write-Host ("... and {0} more apps/fe entries" -f ($publishScope.Count - 40))
  }
}
else {
  Write-Host 'No dirty files under apps/fe'
}

Write-Host ("Outside publish scope dirty files: {0}" -f $outsideScope.Count)
if ($outsideScope.Count) {
  $outsideScope | Select-Object -First 20 | ForEach-Object { Write-Host $_ }
  if ($outsideScope.Count -gt 20) {
    Write-Host ("... and {0} more outside-scope entries" -f ($outsideScope.Count - 20))
  }
}

$env:CLOUDFLARE_API_TOKEN = $token
$whoamiOutput = (& npx wrangler whoami --config $configPath 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) {
  throw "wrangler whoami failed.`n$whoamiOutput"
}
if ($whoamiOutput -notmatch [regex]::Escape($expectedAccountId)) {
  throw "Cloudflare account mismatch. Expected $expectedAccountId.`n$whoamiOutput"
}

Write-Host ("Cloudflare account verified: {0}" -f $expectedAccountId) -ForegroundColor Green

if ($PreflightOnly) {
  Write-Host 'Preflight only. No deploy executed.' -ForegroundColor Green
  exit 0
}

Push-Location $repoRoot
try {
  & npx wrangler deploy --config apps/fe/wrangler.jsonc
  if ($LASTEXITCODE -ne 0) {
    throw 'wrangler deploy failed'
  }
}
finally {
  Pop-Location
}
