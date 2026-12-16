#requires -Version 5.1
# z-skill 共享事实源：技能清单从文件系统派生，路径比较与 frontmatter 解析各只有一份实现。
# install.ps1 / uninstall.ps1 / scripts/doctor.ps1 必须 dot-source 本文件，不得各自硬编码。

function Get-SkillDirs {
    param([Parameter(Mandatory = $true)][string]$RepoRoot)
    @(Get-ChildItem -LiteralPath (Join-Path $RepoRoot 'skills') -Directory |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'SKILL.md') } |
        Sort-Object Name)
}

function Get-SkillNames {
    param([Parameter(Mandatory = $true)][string]$RepoRoot)
    @(Get-SkillDirs -RepoRoot $RepoRoot | ForEach-Object { $_.Name })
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
    return [string]::Equals((Normalize-Path $A), (Normalize-Path $B), [StringComparison]::OrdinalIgnoreCase)
}

function Get-Frontmatter {
    param([string]$Path)
    $lines = Get-Content -LiteralPath $Path -Encoding UTF8
    if ($lines.Count -lt 3 -or $lines[0].Trim() -ne '---') { throw 'missing frontmatter opening ---' }
    $end = -1
    for ($i = 1; $i -lt $lines.Count; $i++) {
        if ($lines[$i].Trim() -eq '---') { $end = $i; break }
    }
    if ($end -lt 0) { throw 'missing frontmatter closing ---' }
    $name = $null
    $desc = $null
    $descLines = @()
    $collectDesc = $false
    for ($i = 1; $i -lt $end; $i++) {
        $line = $lines[$i]
        if ($collectDesc) {
            if ($line -match '^\s+(.*)$') { $descLines += $Matches[1].Trim(); continue }
            if ($line.Trim() -eq '') { continue }
            $collectDesc = $false
        }
        if ($line -match '^name:\s*(.+?)\s*$') {
            $name = $Matches[1].Trim('"', "'")
        }
        elseif ($line -match '^description:\s*(.*)$') {
            $rest = $Matches[1].Trim()
            if ($rest -match '^[>|][+-]?$') {
                $collectDesc = $true
                $descLines = @()
            }
            else {
                $desc = $rest.Trim('"', "'")
            }
        }
    }
    if ($collectDesc) { $desc = ($descLines -join ' ').Trim() }
    return [pscustomobject]@{ Name = $name; Description = $desc }
}
