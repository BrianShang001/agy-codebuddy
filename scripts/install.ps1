#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Install agy-codebuddy as a Google Antigravity Plugin on Windows (PowerShell 7+).
#>
param(
  [switch]$SkipGlobalWatch
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TargetDir = Join-Path $HOME '.gemini\config\plugins\agy-codebuddy'

Write-Host "Installing agy-codebuddy into: $TargetDir" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$CopyItems = @('plugin.json', 'mcp_config.json', 'package.json', 'README.md', 'README_EN.md', 'LICENSE', 'assets', 'bin', 'ui', 'skills', 'scripts')
foreach ($item in $CopyItems) {
  $src = Join-Path $RepoRoot $item
  if (Test-Path $src) {
    Copy-Item -Path $src -Destination $TargetDir -Recurse -Force
  }
}

if (-not $SkipGlobalWatch) {
  $NpmBin = Join-Path $env:APPDATA 'npm'
  if (Test-Path $NpmBin) {
    $WatchJs = Join-Path $TargetDir 'bin\cb-watch.mjs'
    $CmdContent = "@echo off`r`nnode `"$WatchJs`" %*`r`n"
    $Ps1Content = "#!/usr/bin/env pwsh`r`n& node `"$WatchJs`" @args`r`nexit `$LASTEXITCODE`r`n"
    Set-Content -Path (Join-Path $NpmBin 'cb-watch.cmd') -Value $CmdContent -Encoding ASCII
    Set-Content -Path (Join-Path $NpmBin 'cb-watch.ps1') -Value $Ps1Content -Encoding UTF8
    Write-Host "Installed global command: cb-watch ($NpmBin)" -ForegroundColor Green
  } else {
    Write-Host "Skipped global cb-watch shim ($NpmBin not found)." -ForegroundColor Yellow
  }
}

Write-Host "`nRunning environment doctor..." -ForegroundColor Cyan
& node (Join-Path $TargetDir 'scripts\doctor.mjs')

Write-Host "`nDone! Open Antigravity -> Customizations -> Installed to verify 'CodeBuddy Workbench', then open '+' -> 'CodeBuddy 实时看板' or 'CodeBuddy 中控调试台' in the side panel." -ForegroundColor Green
