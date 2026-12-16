#requires -Version 5.1
[CmdletBinding()]
param(
    [switch]$Check,
    [switch]$Force,
    [switch]$KeepLegacyLinks,
    [switch]$NoAgents
)

$ErrorActionPreference = 'Stop'
$repoRoot = $PSScriptRoot
$skillNames = @('work', 'desktop', 're', 'edge-browser')
$dshHome = Join-Path $env:USERPROFILE '.dsh'
$skillsRoot = Join-Path $dshHome 'skills'
$agentsPath = Join-Path $dshHome 'AGENTS.md'
$rulesPath = Join-Path $repoRoot 'rules\AGENTS.md'
$browserApp = Join-Path (Join-Path $dshHome 'browser') 'app'
$browserAppSrc = Join-Path $repoRoot 'skills\edge-browser\app'
$machineDir = Join-Path $dshHome 'machine'
$legacySkillsRoot = Join-Path $env:USERPROFILE '.agents\skills'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = $null

function Get-LinkTarget {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.LinkType -notin @('Junction', 'SymbolicLink')) { return $null }
    $target = @($item.Target) | Where-Object { $_ } | Select-Object -First 1
    return $target
}

function Normalize-Path {
    param([string]$Path)
    if (-not $Path) { return $null }
    try { return [IO.Path]::GetFullPath($Path).TrimEnd('\', '/') }
    catch { return $Path.TrimEnd('\', '/') }
}

function Test-SamePath {
    param([string]$A, [string]$B)
    if (-not $A -or -not $B) { return $false }
    return ([string]::Equals((Normalize-Path $A), (Normalize-Path $B), [StringComparison]::OrdinalIgnoreCase))
}

function Remove-Link {
    param([string]$Path)
    cmd /c rmdir "$Path" | Out-Null
    if (Test-Path -LiteralPath $Path) { throw "could not remove link: $Path" }
}

function Ensure-BackupDir {
    if (-not $script:backupDir) {
        $script:backupDir = Join-Path (Join-Path $dshHome 'backups') ("z-skill-" + $stamp)
        New-Item -ItemType Directory -Force -Path $script:backupDir | Out-Null
    }
    return $script:backupDir
}

function Ensure-Junction {
    param([string]$Name, [string]$Source, [string]$Destination)
    $skillFile = Join-Path $Source 'SKILL.md'
    if (-not (Test-Path -LiteralPath $skillFile)) { throw "source skill missing: $skillFile" }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
    if (Test-Path -LiteralPath $Destination) {
        $item = Get-Item -LiteralPath $Destination -Force
        if ($item.LinkType -notin @('Junction', 'SymbolicLink')) {
            throw "REAL directory exists at '$Destination'. Refusing to delete it. Move/remove it yourself, then re-run."
        }
        $current = @($item.Target) | Where-Object { $_ } | Select-Object -First 1
        if (Test-SamePath $current $Source) {
            Write-Host "ok (already linked): $Destination -> $Source"
            return
        }
        Remove-Link $Destination
    }
    New-Item -ItemType Junction -Path $Destination -Target $Source -ErrorAction Stop | Out-Null
    $destSkill = Join-Path $Destination 'SKILL.md'
    if (-not (Test-Path -LiteralPath $destSkill)) { throw "junction did not resolve: $destSkill" }
    $destText = Get-Content -LiteralPath $destSkill -Raw -Encoding UTF8
    $srcText = Get-Content -LiteralPath $skillFile -Raw -Encoding UTF8
    if ($destText -ne $srcText) { throw "junction content mismatch: $Destination" }
    Write-Host "installed: $Destination -> $Source"
}

function Ensure-MachineStubs {
    if (-not (Test-Path -LiteralPath $machineDir)) {
        New-Item -ItemType Directory -Force -Path $machineDir | Out-Null
    }
    $stubs = @{
        'README.md' = "# Local machine facts`n`nThis directory holds this machine's environment/security notes. It is intentionally NOT part of the public z-skill repository.`n"
        'skills.md' = "# Local skill installation`n`nSkill sources are linked (junction), never copied. z-skill installs its skills into ~/.dsh/skills.`n"
        'browser.md' = "# Local browser wrapper`n`nMachine-specific browser wrapper details live here; the edge-browser skill owns the generic API.`n"
        'fleet.md' = "# Local fleet / sync notes`n`nRemote machines, SSH aliases, frp, SVN/Git sync notes live here.`n"
    }
    foreach ($name in $stubs.Keys) {
        $file = Join-Path $machineDir $name
        if (-not (Test-Path -LiteralPath $file)) {
            Set-Content -LiteralPath $file -Value $stubs[$name] -Encoding UTF8
            Write-Host "created local fact stub: $file"
        }
    }
}

function Set-RootAgentsLink {
    if ($NoAgents) { Write-Host 'skipped root AGENTS link (-NoAgents)'; return }
    if (-not (Test-Path -LiteralPath $rulesPath)) { throw "rules source missing: $rulesPath" }
    New-Item -ItemType Directory -Force -Path $dshHome | Out-Null
    if (Test-Path -LiteralPath $agentsPath) {
        $item = Get-Item -LiteralPath $agentsPath -Force
        if ($item.LinkType -in @('Junction', 'SymbolicLink')) {
            $current = @($item.Target) | Where-Object { $_ } | Select-Object -First 1
            if (Test-SamePath $current $rulesPath) {
                Write-Host "ok (already linked): $agentsPath -> $rulesPath"
                return
            }
        }
        if ($item.PSIsContainer) { throw "AGENTS.md path is a directory: $agentsPath" }
        if (-not $Force) {
            throw "existing AGENTS.md is not a z-skill link: $agentsPath. Back up/migrate its content (machine facts belong in ~/.dsh/machine/), then re-run with -Force."
        }
        $backup = Ensure-BackupDir
        $saved = Join-Path $backup 'AGENTS.md'
        Move-Item -LiteralPath $agentsPath -Destination $saved -Force
        Write-Host "backed up old AGENTS.md: $saved"
        try {
            New-Item -ItemType SymbolicLink -Path $agentsPath -Target $rulesPath -ErrorAction Stop | Out-Null
        }
        catch {
            Move-Item -LiteralPath $saved -Destination $agentsPath -Force -ErrorAction SilentlyContinue
            throw "could not create AGENTS.md symlink (run elevated / enable Developer Mode): $($_.Exception.Message)"
        }
    }
    else {
        New-Item -ItemType SymbolicLink -Path $agentsPath -Target $rulesPath -ErrorAction Stop | Out-Null
    }
    $link = Get-LinkTarget $agentsPath
    if (-not (Test-SamePath $link $rulesPath)) { throw "AGENTS.md link verification failed" }
    Write-Host "installed root rules: $agentsPath -> $rulesPath"
}

function Set-EdgeAppLink {
    $src = $browserAppSrc
    if (-not (Test-Path -LiteralPath (Join-Path $src 'cli.mjs'))) { throw "edge-browser app missing: $src" }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $browserApp) | Out-Null
    if (Test-Path -LiteralPath $browserApp) {
        $item = Get-Item -LiteralPath $browserApp -Force
        if ($item.LinkType -in @('Junction', 'SymbolicLink')) {
            $current = @($item.Target) | Where-Object { $_ } | Select-Object -First 1
            if (Test-SamePath $current $src) { Write-Host "ok (already linked): $browserApp -> $src"; return }
            Remove-Link $browserApp
        }
        elseif ($item.PSIsContainer) {
            if (-not $Force) {
                throw "REAL directory at browser app path: $browserApp. Move it or re-run with -Force to back it up and replace it with a junction."
            }
            $backup = Ensure-BackupDir
            $saved = Join-Path $backup 'browser-app'
            Move-Item -LiteralPath $browserApp -Destination $saved
            Write-Host "backed up old browser app dir: $saved"
            try {
                New-Item -ItemType Junction -Path $browserApp -Target $src -ErrorAction Stop | Out-Null
            }
            catch {
                Move-Item -LiteralPath $saved -Destination $browserApp -Force -ErrorAction SilentlyContinue
                throw "could not replace browser app: $($_.Exception.Message)"
            }
            Write-Host "installed browser app: $browserApp -> $src"
            return
        }
        else { throw "unexpected file at browser app path: $browserApp" }
    }
    New-Item -ItemType Junction -Path $browserApp -Target $src -ErrorAction Stop | Out-Null
    Write-Host "installed browser app: $browserApp -> $src"
}

function Check-Installed {
    $errors = @()
    $warnings = @()
    foreach ($name in $skillNames) {
        $dest = Join-Path $skillsRoot $name
        $src = Join-Path $repoRoot (Join-Path 'skills' $name)
        if (-not (Test-Path -LiteralPath $dest)) { $errors += "missing skill junction: $dest"; continue }
        $item = Get-Item -LiteralPath $dest -Force
        if ($item.LinkType -notin @('Junction', 'SymbolicLink')) { $errors += "not a link: $dest"; continue }
        $target = @($item.Target) | Where-Object { $_ } | Select-Object -First 1
        if (-not (Test-SamePath $target $src)) { $errors += "wrong target: $dest -> $target (expected $src)" }
        if (-not (Test-Path -LiteralPath (Join-Path $dest 'SKILL.md'))) { $errors += "SKILL.md missing via junction: $dest" }
    }
    if (-not $NoAgents) {
        if (-not (Test-Path -LiteralPath $agentsPath)) { $errors += "missing root AGENTS link: $agentsPath" }
        else {
            $item = Get-Item -LiteralPath $agentsPath -Force
            if ($item.LinkType -ne 'SymbolicLink') { $errors += "root AGENTS is not a symlink: $agentsPath (type=$($item.LinkType))" }
            else {
                $target = @($item.Target) | Where-Object { $_ } | Select-Object -First 1
                if (-not (Test-SamePath $target $rulesPath)) { $errors += "root AGENTS points elsewhere: $target" }
            }
        }
    }
    if (-not (Test-Path -LiteralPath $browserApp)) { $errors += "missing browser app junction: $browserApp" }
    else {
        $item = Get-Item -LiteralPath $browserApp -Force
        if ($item.LinkType -notin @('Junction', 'SymbolicLink')) { $errors += "browser app is a real directory: $browserApp" }
        else {
            $target = @($item.Target) | Where-Object { $_ } | Select-Object -First 1
            if (-not (Test-SamePath $target $browserAppSrc)) { $errors += "browser app points elsewhere: $target" }
        }
    }
    foreach ($name in @('README.md', 'skills.md', 'browser.md', 'fleet.md')) {
        if (-not (Test-Path -LiteralPath (Join-Path $machineDir $name))) { $warnings += "local machine fact missing: $(Join-Path $machineDir $name)" }
    }
    foreach ($legacyName in @('grill-me')) {
        foreach ($base in @($skillsRoot, $legacySkillsRoot)) {
            $legacy = Join-Path $base $legacyName
            if (Test-Path -LiteralPath $legacy) { $warnings += "legacy skill still present: $legacy" }
        }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $repoRoot 'skills\desktop\desk.exe'))) {
        $warnings += "desktop binary not built: run build.cmd in skills\desktop or download the desktop-v* release asset (desk.exe)"
    }
    foreach ($w in $warnings) { Write-Host "WARN: $w" -ForegroundColor Yellow }
    if ($errors.Count -gt 0) {
        foreach ($e in $errors) { Write-Host "FAIL: $e" -ForegroundColor Red }
        exit 1
    }
    Write-Host 'OK: z-skill installation verified.'
}

try {
    if (-not (Test-Path -LiteralPath $rulesPath)) { throw "not a z-skill checkout: $repoRoot" }
    $doctor = Join-Path $repoRoot 'scripts\doctor.ps1'
    if (Test-Path -LiteralPath $doctor) {
        & $doctor -RepoRoot $repoRoot
        if ($LASTEXITCODE -ne 0) { throw 'repository doctor failed' }
    }
    if ($Check) {
        Check-Installed
        exit 0
    }
    New-Item -ItemType Directory -Force -Path $dshHome | Out-Null
    New-Item -ItemType Directory -Force -Path $skillsRoot | Out-Null
    foreach ($name in $skillNames) {
        Ensure-Junction -Name $name -Source (Join-Path $repoRoot (Join-Path 'skills' $name)) -Destination (Join-Path $skillsRoot $name)
    }
    if (-not $KeepLegacyLinks) {
        if (-not (Test-SamePath $legacySkillsRoot $skillsRoot)) {
            foreach ($name in $skillNames) {
                $legacy = Join-Path $legacySkillsRoot $name
                if (Test-Path -LiteralPath $legacy) {
                    $item = Get-Item -LiteralPath $legacy -Force
                    if ($item.LinkType -in @('Junction', 'SymbolicLink')) {
                        Remove-Link $legacy
                        Write-Host "removed legacy link: $legacy"
                    }
                    else { Write-Warning "legacy REAL directory left untouched: $legacy" }
                }
            }
        }
        foreach ($legacyName in @('grill-me')) {
            foreach ($base in @($skillsRoot, $legacySkillsRoot)) {
                $legacy = Join-Path $base $legacyName
                if (-not (Test-Path -LiteralPath $legacy)) { continue }
                $item = Get-Item -LiteralPath $legacy -Force
                if ($item.LinkType -in @('Junction', 'SymbolicLink')) {
                    Remove-Link $legacy
                    Write-Host "removed legacy skill link: $legacy"
                }
                else { Write-Warning "legacy REAL skill directory left untouched: $legacy" }
            }
        }
    }
    Set-RootAgentsLink
    Ensure-MachineStubs
    Set-EdgeAppLink
    Write-Host ''
    Write-Host 'Install complete. Open a NEW DSH session to pick up the skills and the root AGENTS file.'
    Write-Host 'Machine facts live in ~/.dsh/machine/ (not in this public repository).'
    Write-Host ''
    Check-Installed
    exit 0
}
catch {
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
