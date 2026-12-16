#requires -Version 5.1
[CmdletBinding()]
param(
    [switch]$Force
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

function Normalize-Path([string]$Path) {
    if (-not $Path) { return $null }
    try { return [IO.Path]::GetFullPath($Path).TrimEnd('\', '/') } catch { return $Path.TrimEnd('\', '/') }
}
function Test-SamePath([string]$A, [string]$B) {
    if (-not $A -or -not $B) { return $false }
    return [string]::Equals((Normalize-Path $A), (Normalize-Path $B), [StringComparison]::OrdinalIgnoreCase)
}
function Remove-ManagedLink([string]$Path, [string]$ExpectedSource, [string]$Label) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.LinkType -notin @('Junction', 'SymbolicLink')) {
        Write-Warning "refusing to delete REAL directory: $Path"
        return
    }
    $target = @($item.Target) | Where-Object { $_ } | Select-Object -First 1
    if (-not $Force -and -not (Test-SamePath $target $ExpectedSource)) {
        Write-Warning "not removing $Label (points elsewhere): $Path -> $target"
        return
    }
    cmd /c rmdir "$Path" | Out-Null
    Write-Host "removed $Label : $Path"
}

try {
    foreach ($name in $skillNames) {
        Remove-ManagedLink (Join-Path $skillsRoot $name) (Join-Path $repoRoot (Join-Path 'skills' $name)) "skill link ($name)"
    }
    if (Test-Path -LiteralPath $agentsPath) {
        $item = Get-Item -LiteralPath $agentsPath -Force
        if ($item.LinkType -eq 'SymbolicLink') {
            $target = @($item.Target) | Where-Object { $_ } | Select-Object -First 1
            if ($Force -or (Test-SamePath $target $rulesPath)) {
                Remove-Item -LiteralPath $agentsPath -Force
                Write-Host "removed root AGENTS symlink: $agentsPath"
            }
            else { Write-Warning "root AGENTS points elsewhere; left untouched" }
        }
        else { Write-Warning "root AGENTS is a real file; left untouched" }
    }
    Remove-ManagedLink $browserApp $browserAppSrc "browser app link"
    Write-Host 'Uninstall complete. Local machine facts under ~/.dsh/machine and backups are preserved.'
    Write-Host 'If you had an old AGENTS.md, find its backup under ~/.dsh/backups/.'
    exit 0
}
catch {
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
