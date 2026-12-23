#Requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
# This script lives at <skill root>\scripts; the skill root is this checkout of
# skills/edge-browser, with SKILL.md at its top level.
$repo = Split-Path $PSScriptRoot -Parent
if (-not (Test-Path -LiteralPath (Join-Path $repo 'SKILL.md'))) {
  throw "SKILL.md not found in $repo; this script must stay inside the skill directory."
}
if (-not (Test-Path -LiteralPath (Join-Path $repo 'app\cli.mjs'))) {
  throw "app\cli.mjs not found in $repo."
}

$dsh = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$app = Join-Path $dsh 'browser\app'
$skill = Join-Path $dsh 'skills\edge-browser'
$npmBin = Join-Path $env:APPDATA 'npm'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js 22+ is required and must be on PATH.' }

$version = (& $node -p "process.versions.node").Trim()
$major = [int]($version.Split('.')[0])
if ($major -lt 22) { throw "Node.js 22+ is required (found $version)." }

New-Item -ItemType Directory -Force -Path (Split-Path $app), (Split-Path $skill), $npmBin | Out-Null

function Remove-Link([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
    # rmdir removes the junction itself; it never touches the target.
    cmd /c rmdir "$Path" | Out-Null
  } else {
    throw "REAL directory exists at '$Path'. Refusing to delete it. Move/remove it yourself, then re-run."
  }
}

function Install-Junction([string]$Source, [string]$Dest) {
  Remove-Link $Dest
  New-Item -ItemType Junction -Path $Dest -Target $Source | Out-Null
}

# The runtime and the skill directory become junctions, never copies: an installed
# bridge always runs the code and reads the docs straight from this checkout.
Install-Junction (Join-Path $repo 'app') $app
Install-Junction $repo $skill

$cli = Join-Path $app 'cli.mjs'
$cmd = @"
@echo off
"$node" "$cli" %*
exit /b %ERRORLEVEL%
"@
Set-Content -Path (Join-Path $npmBin 'dshedge.cmd') -Value $cmd -Encoding ASCII

$ps1 = @"
& "$node" "$cli" @args
exit `$LASTEXITCODE
"@
Set-Content -Path (Join-Path $npmBin 'dshedge.ps1') -Value $ps1 -Encoding UTF8

Write-Host ''
Write-Host 'Installed (junctions to this checkout):'
Write-Host "  runtime : $app -> $repo\app"
Write-Host "  skill   : $skill -> $repo"
Write-Host "  shims   : $npmBin\dshedge.cmd, dshedge.ps1"
Write-Host ''
Write-Host 'Next:'
Write-Host '  dshedge live ensure'
Write-Host '  dshedge live tabs'
Write-Host ''
Write-Host 'The runtime and skill follow this repository. Edits here take effect on the'
Write-Host 'next bridge start; no reinstall is needed.'
Write-Host ''
Write-Host 'Profiles are created under DSH_HOME\browser on first use (default %USERPROFILE%\.dsh\browser).'
