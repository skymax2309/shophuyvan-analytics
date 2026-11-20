param(
  [ValidateSet('all', 'placement', 'coupling', 'synthetic')]
  [string]$Check = 'all'
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$errors = New-Object System.Collections.Generic.List[string]

function Fail([string]$msg) {
  $script:errors.Add($msg) | Out-Null
}

# 1. Root hygiene & empty directory guard
if ($Check -in @('all', 'placement')) {
  $allowedRootFiles = @(
    'AGENTS.md',
    'RULES.md',
    'PROJECT_PROFILE.json',
    'PROJECT_NOTES.md',
    'ENFORCEMENT_POLICY.json',
    'README.md',
    '.env.example',
    '.env',
    '.env.local',
    'profiles.local.json',
    'profilesomihub.local.json',
    '.gitignore',
    '.graphifyignore',
    'index.html',
    'dashboard.html',
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'tsconfig.base.json'
  )
  $allowedRootDirs = @(
    'apps',
    'services',
    'packages',
    'assets',
    'docs',
    'ops',
    'tests',
    'state',
    'output',
    '.chrome-profile',
    '.wrangler',
    '.git',
    'archive',
    'graphify-out',
    'node_modules'
  )

  foreach ($item in Get-ChildItem -LiteralPath $projectRoot -Force) {
    if ($item.PSIsContainer) {
      if ($allowedRootDirs -notcontains $item.Name) {
        Fail "ROOT_HYGIENE_VIOLATION: Unexpected root directory '$($item.Name)'."
      }
    } else {
      $isAllowed = ($allowedRootFiles -contains $item.Name) -or ($item.Name -like '*.local.json')
      if (-not $isAllowed) {
        Fail "ROOT_HYGIENE_VIOLATION: Misplaced root file '$($item.Name)'. Move it to its designated functional folder."
      }
    }
  }

  # No empty directories in tracked source/docs/ops/tests/packages/apps/services
  foreach ($dirName in @('apps', 'services', 'packages', 'docs', 'ops', 'tests', 'state')) {
    $target = Join-Path $projectRoot $dirName
    if (Test-Path -LiteralPath $target -PathType Container) {
      $allDirs = Get-ChildItem -LiteralPath $target -Directory -Recurse -Force
      foreach ($d in $allDirs) {
        if ($d.FullName -match '[\\/](\.wrangler|node_modules|\.git)([\\/]|$)') { continue }
        $children = Get-ChildItem -LiteralPath $d.FullName -Force
        if ($children.Count -eq 0) {
          Fail "EMPTY_FOLDER_VIOLATION: Empty directory detected at '$($d.FullName)'."
        }
      }
    }
  }
}

# 2. Forbidden coupling check in generic layers (Rule 21.9 / 21.11)
if ($Check -in @('all', 'coupling')) {
  $genericFiles = @(
    (Join-Path $projectRoot 'services\app\src\core\connector-registry.ts'),
    (Join-Path $projectRoot 'apps\web\src\lib\channel-registry.client.ts'),
    (Join-Path $projectRoot 'packages\contracts\channel-connector.contract.ts')
  )
  $forbiddenPattern = '(?i)[''"](shopee|tiktok|lazada|woocommerce|shopify)[''"]'
  foreach ($f in $genericFiles) {
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) {
      Fail "GENERIC_LAYER_MISSING: Expected file '$f' not found."
      continue
    }
    $content = Get-Content -LiteralPath $f -Raw -Encoding UTF8
    # Strip JSDoc/line comments before scanning executable code
    $codeOnly = [regex]::Replace($content, '/\*[\s\S]*?\*/|//.*', '')
    if ($codeOnly -match $forbiddenPattern) {
      Fail "FORBIDDEN_CHANNEL_COUPLING: Concrete channel ID found in generic layer '$f'."
    }
  }
}

# 3. Synthetic extension check (Rule 21.10)
if ($Check -in @('all', 'synthetic')) {
  $registryFile = Join-Path $projectRoot 'services\app\src\core\connector-registry.ts'
  if (-not (Test-Path -LiteralPath $registryFile -PathType Leaf)) {
    Fail "SYNTHETIC_CHECK_MISSING_REGISTRY: '$registryFile' not found."
  } else {
    $regCode = Get-Content -LiteralPath $registryFile -Raw -Encoding UTF8
    foreach ($requiredMember in @('register(', 'unregister(', 'resolve(', 'listManifests(')) {
      if (-not $regCode.Contains($requiredMember)) {
        Fail "SYNTHETIC_EXTENSION_CONTRACT_MISSING: '$requiredMember' missing in connector-registry.ts."
      }
    }
  }
}

if ($errors.Count -gt 0) {
  foreach ($err in $errors) {
    Write-Output "FAIL: $err"
  }
  exit 2
}

Write-Output "OMIHUB_ARCHITECTURE_GUARD=PASS (check=$Check)"
exit 0
