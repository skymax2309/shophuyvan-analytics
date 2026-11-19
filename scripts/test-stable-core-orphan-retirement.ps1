# Permanent regression for the owner-reviewed Stable Core orphan retirement.
# Read-only to product source. Emits a small JSON test receipt, not a runtime fixture.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$root = Split-Path -Parent $repo
$workId = 'SHV-STABLE-CORE-ORPHAN-RETIRE-20261119'
$results = [System.Collections.Generic.List[object]]::new()

function Check([string]$name, [bool]$passed, [string]$detail) {
  $script:results.Add([pscustomobject]@{ name = $name; passed = $passed; detail = $detail })
  if ($passed) { Write-Output ('PASS: ' + $name) }
  else { Write-Output ('FAIL: ' + $name + ': ' + $detail) }
}

$removed = @(
  'apps/chat-worker-api/src/core/customer-core.js',
  'apps/chat-worker-api/src/core/identity-core.js',
  'apps/worker-api/src/features/shopee/api/marketplaceClient.js'
)
foreach ($rel in $removed) {
  Check ('retired ' + $rel) (-not (Test-Path -LiteralPath (Join-Path $repo $rel))) 'old source must not exist'
}

$sourceRoots = @(
  (Join-Path $repo 'apps/chat-worker-api/src'),
  (Join-Path $repo 'apps/worker-api/src'),
  (Join-Path $repo 'apps/fe'),
  (Join-Path $repo 'scripts')
)
$sourceFiles = Get-ChildItem -Path $sourceRoots -Recurse -File -Include '*.js','*.mjs','*.html','*.toml' |
  Where-Object { $_.FullName -notmatch '[\\/](node_modules|\\.wrangler|graphify-out)[\\/]' }
$references = @($sourceFiles | Select-String -Pattern '[\\/]customer-core\\.js','[\\/]identity-core\\.js','[\\/]marketplaceClient\\.js')
Check 'no surviving code/script/HTML/TOML import path' ($references.Count -eq 0) (($references | Select-Object -First 5 | ForEach-Object { $_.Path + ':' + $_.LineNumber }) -join '; ')

$canonical = @(
  'apps/chat-worker-api/src/index.js',
  'apps/chat-worker-api/src/core/message-normalize.js',
  'apps/worker-api/src/index.js',
  'apps/worker-api/src/features/shopee/api/product.js'
)
foreach ($rel in $canonical) {
  Check ('canonical kept ' + $rel) (Test-Path -LiteralPath (Join-Path $repo $rel)) 'must exist'
}

$failed = @($results | Where-Object { -not $_.passed }).Count
$receipt = [ordered]@{
  schema = 'shv-work-test-evidence/v1'
  status = $(if ($failed -eq 0) { 'PASS' } else { 'FAIL' })
  workId = $workId
  scope = 'analytics'
  task = 'Retire only three unreferenced worker/chat modules and preserve canonical owners'
  counts = @{ total = $results.Count; failed = $failed }
  testCommand = 'powershell -NoProfile -File scripts/test-stable-core-orphan-retirement.ps1'
  results = @($results)
  checks = 'Static source path + canonical entrypoint regression, not authenticated or production E2E'
  production = @{ released = $false; d1Writes = 0; codeOnly = $true }
}
$outPath = Join-Path $root 'output/evidence/engineering-governance/SHV_STABLE_CORE_ORPHAN_RETIREMENT_20261119.json'
[IO.File]::WriteAllText($outPath, ($receipt | ConvertTo-Json -Depth 7) + "`n", [Text.UTF8Encoding]::new($false))
Write-Output ('TEST_RESULT=' + $receipt.status + '; TOTAL=' + $results.Count + '; FAILED=' + $failed)
Write-Output ('TEST_EVIDENCE=' + $outPath)
if ($failed -ne 0) { throw 'SHV_STABLE_CORE_ORPHAN_RETIREMENT_TEST_FAILED' }
