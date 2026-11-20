# OmiHub SaaS ERP - Automated Cloudflare Deployment Pipeline (Rule 28 and Rule 6)
# Reads credentials exclusively from profilesomihub.local.json (Zero prompts)

param(
  [switch]$SkipTests,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $projectRoot

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " OMIHUB SAAS ERP - CLOUDFLARE PRODUCTION DEPLOYMENT" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Load Cloudflare Profile from profilesomihub.local.json
$profileFile = Join-Path $projectRoot 'profilesomihub.local.json'
if (-not (Test-Path -LiteralPath $profileFile)) {
  throw "CANNOT_DEPLOY: Profile file '$profileFile' missing."
}

$profile = Get-Content -LiteralPath $profileFile -Raw -Encoding UTF8 | ConvertFrom-Json
$cf = $profile.omihub

$env:CLOUDFLARE_ACCOUNT_ID = $cf.cf_account_id
$env:CLOUDFLARE_API_TOKEN = $cf.cf_api_token

Write-Host "[1/4] Loaded Cloudflare Account ID: $($cf.cf_account_id)" -ForegroundColor Green
Write-Host "      D1 Target: $($cf.d1_db_name) ($($cf.d1_database_id))" -ForegroundColor Gray
Write-Host "      R2 Bucket: $($cf.r2_bucket_name)" -ForegroundColor Gray

# 2. Pre-deployment Verification and Quality Gates
if (-not $SkipTests) {
  Write-Host "[2/4] Running Quality Gates and Test Suites..." -ForegroundColor Yellow

  powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $projectRoot 'tests\architecture\file-placement.guard.test.ps1') -Check all
  if ($LASTEXITCODE -ne 0) { throw "ARCHITECTURE_GUARD_FAILED: Fix file placement before deployment." }

  npm test
  if ($LASTEXITCODE -ne 0) { throw "UNIT_INTEGRATION_TESTS_FAILED: Aborting deployment." }
} else {
  Write-Host "[2/4] Skipping tests (-SkipTests specified)." -ForegroundColor DarkYellow
}

if ($DryRun) {
  Write-Host "[3/4] DryRun mode active: Skipping remote Cloudflare API mutations." -ForegroundColor Yellow
  Write-Host "DEPLOYMENT_DRY_RUN=PASS" -ForegroundColor Green
  exit 0
}

# 3. Deploy Cloudflare Workers Backend API
Write-Host "[3/4] Deploying Backend Worker API (omihub-api)..." -ForegroundColor Yellow
$wranglerConfig = Join-Path $projectRoot 'services\app\wrangler.toml'
npx wrangler deploy --config $wranglerConfig

if ($LASTEXITCODE -ne 0) {
  throw "WRANGLER_WORKER_DEPLOY_FAILED"
}

Write-Host "Backend Worker API Deployed Successfully!" -ForegroundColor Green

# 4. Stage Safe Public Web Bundle and Deploy Cloudflare Pages Frontend (omihub)
Write-Host "[4/4] Staging Safe Public Web Bundle and Deploying Cloudflare Pages (omihub)..." -ForegroundColor Yellow
$pagesDistDir = Join-Path $projectRoot 'output\release\pages-web'
if (Test-Path -LiteralPath $pagesDistDir) {
  Remove-Item -LiteralPath $pagesDistDir -Recurse -Force
}
New-Item -ItemType Directory -Path (Join-Path $pagesDistDir 'assets\branding') -Force | Out-Null

Copy-Item -LiteralPath (Join-Path $projectRoot 'index.html') -Destination (Join-Path $pagesDistDir 'index.html') -Force
Copy-Item -LiteralPath (Join-Path $projectRoot 'dashboard.html') -Destination (Join-Path $pagesDistDir 'dashboard.html') -Force
Copy-Item -Path (Join-Path $projectRoot 'assets\branding\*.svg') -Destination (Join-Path $pagesDistDir 'assets\branding') -Force

# Block AI scrapers on public static edge deployment (Rule 6)
$robotsContent = @"
User-agent: *
Disallow: /api/
Disallow: /state/
Disallow: /output/
"@
Set-Content -LiteralPath (Join-Path $pagesDistDir 'robots.txt') -Value $robotsContent -Encoding UTF8

# Cloudflare Pages 200 Proxy rule for API routing to Worker backend
$redirectsContent = @"
/api/* https://omihub-api.zachary2312379.workers.dev/api/:splat 200
"@
Set-Content -LiteralPath (Join-Path $pagesDistDir '_redirects') -Value $redirectsContent -Encoding UTF8

# Ensure Cloudflare Pages project exists before deploying
$prevPref = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$null = npx wrangler pages project create omihub --production-branch master 2>&1
$ErrorActionPreference = $prevPref

npx wrangler pages deploy $pagesDistDir --project-name omihub --branch master
if ($LASTEXITCODE -ne 0) {
  throw "WRANGLER_PAGES_DEPLOY_FAILED"
}

Write-Host "==========================================================" -ForegroundColor Green
Write-Host " OMIHUB DEPLOYMENT COMPLETE AND OPERATIONAL!" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green
exit 0
