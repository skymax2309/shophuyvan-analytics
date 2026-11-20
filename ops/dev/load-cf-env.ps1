<#
.SYNOPSIS
  Loads Cloudflare and project credentials from profilesomihub.local.json
.DESCRIPTION
  Used across all ops scripts in OmiHub to avoid re-asking the user for credentials.
#>
function Get-OmiHubCloudflareProfile {
  [CmdletBinding()]
  param (
    [string]$ProjectRoot = "D:\OmiHub"
  )
  $profileFile = Join-Path $ProjectRoot "profilesomihub.local.json"
  if (-not (Test-Path $profileFile)) {
    throw "Profile file not found: $profileFile"
  }
  $json = Get-Content $profileFile -Raw | ConvertFrom-Json
  return $json.omihub
}
