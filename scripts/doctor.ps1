#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
. (Join-Path $PSScriptRoot 'zskill-common.ps1')
$errors = @()
$warnings = @()

function Add-Error([string]$Message) { $script:errors += $Message }
function Add-Warning([string]$Message) { $script:warnings += $Message }

$required = @(
    'rules\AGENTS.md',
    'install.ps1',
    'uninstall.ps1',
    'scripts\doctor.ps1',
    'scripts\zskill-common.ps1',
    'skills\work\references\routing.md',
    'skills\work\references\delivery.md',
    'skills\work\references\clarify.md',
    'skills\work\references\review.md',
    'skills\work\references\reasoning.md',
    'skills\work\templates\state.md',
    'skills\work\templates\project-AGENTS.md'
)
foreach ($rel in $required) {
    $p = Join-Path $RepoRoot $rel
    if (-not (Test-Path -LiteralPath $p)) { Add-Error "missing required file: $rel" }
}

$rules = Join-Path $RepoRoot 'rules\AGENTS.md'
if (Test-Path -LiteralPath $rules) {
    $bytes = (Get-Item -LiteralPath $rules).Length
    $lineCount = (Get-Content -LiteralPath $rules -Encoding UTF8 | Measure-Object -Line).Lines
    if ($bytes -gt 4096 -or $lineCount -gt 60) {
        Add-Warning "rules/AGENTS.md is $bytes bytes / $lineCount lines; keep the always-on layer short and move details to work references (not a hard failure)"
    }
}

# 每个 skills/ 下的目录都是技能，必须有 SKILL.md；清单完全由文件系统派生。
$allSkillDirs = @(Get-ChildItem -LiteralPath (Join-Path $RepoRoot 'skills') -Directory -ErrorAction SilentlyContinue)
foreach ($dir in $allSkillDirs) {
    if (-not (Test-Path -LiteralPath (Join-Path $dir.FullName 'SKILL.md'))) {
        Add-Error "missing SKILL.md in skill directory: skills/$($dir.Name)"
    }
}

$skillDirs = Get-SkillDirs -RepoRoot $RepoRoot
foreach ($dir in $skillDirs) {
    $skillFile = Join-Path $dir.FullName 'SKILL.md'
    try {
        $fm = Get-Frontmatter $skillFile
        if (-not $fm.Name) { Add-Error "missing frontmatter name: skills/$($dir.Name)/SKILL.md" }
        else {
            if ($fm.Name -notmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$') { Add-Error "invalid skill name '$($fm.Name)' in skills/$($dir.Name)" }
            if ($fm.Name -ne $dir.Name) { Add-Warning "skill name '$($fm.Name)' differs from folder '$($dir.Name)'" }
        }
        if (-not $fm.Description) { Add-Error "missing frontmatter description: skills/$($dir.Name)/SKILL.md" }
        elseif ($fm.Description.Length -gt 500) { Add-Error "description too long ($($fm.Description.Length) chars) in skills/$($dir.Name) (max 500)" }
    }
    catch {
        Add-Error "invalid frontmatter in skills/$($dir.Name)/SKILL.md: $($_.Exception.Message)"
    }
}

# Public-repo hygiene: no private host facts in text files.
# Generic patterns live here; machine-specific tokens may be added in the
# local (never committed) file ~/.dsh/machine/private-patterns.txt, one regex per line.
$privatePatterns = @(
    '10\.(?!0\.2\.2\b)\d{1,3}\.\d{1,3}\.\d{1,3}',
    '192\.168\.\d{1,3}\.\d{1,3}',
    '172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}',
    '[A-Za-z]:[\\/]Users[\\/][^\\/\s]+',
    '[A-Za-z]:[\\/](?:software|repo|test|work)[\\/]',
    ('id_' + 'rsa'),
    ('id_' + 'ed' + '25519'),
    ('_' + 'ed' + '25519'),
    ('frp' + 'c')
)
$localPatternFile = Join-Path $env:USERPROFILE '.dsh\machine\private-patterns.txt'
if (Test-Path -LiteralPath $localPatternFile) {
    foreach ($line in Get-Content -LiteralPath $localPatternFile -Encoding UTF8) {
        $trimmed = $line.Trim()
        if ($trimmed -and -not $trimmed.StartsWith('#')) { $privatePatterns += $trimmed }
    }
}
$textExt = @('.md','.ps1','.psm1','.yml','.yaml','.json','.py','.js','.mjs','.cjs','.ts','.tsx','.rs','.toml','.cmd','.bat','.sh','.txt','.xml','.c','.h','.cpp','.ini','.cfg','.gitignore','.gitattributes','.lock')
$files = Get-ChildItem -LiteralPath $RepoRoot -Recurse -File -Force -ErrorAction SilentlyContinue
foreach ($file in $files) {
    $rel = $file.FullName.Substring($RepoRoot.Length + 1)
    if ($rel -match '(^|\\)(\.git|\.venv|node_modules|target|__pycache__|\.pytest_cache)(\\|$)') { continue }
    if ($file.Extension.ToLowerInvariant() -notin $textExt -and $file.Name -notin @('.gitignore', '.gitattributes')) { continue }
    $content = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
    if (-not $content) { continue }
    foreach ($pattern in $privatePatterns) {
        if ($content -match $pattern) { Add-Error "private/host-specific text '$($Matches[0])' found in $rel (pattern $pattern)" }
    }
}

if ($ProjectRoot) {
    $state = Join-Path $ProjectRoot '.dsh\state.md'
    if (Test-Path -LiteralPath $state) {
        $tracked = $false
        try {
            & git -C $ProjectRoot ls-files --error-unmatch '.dsh/state.md' 2>$null | Out-Null
            if ($LASTEXITCODE -eq 0) { $tracked = $true }
        }
        catch { }
        if ($tracked) { Add-Error ".dsh/state.md is tracked by Git in $ProjectRoot; it must stay local" }
    }
}

# If this is a committed checkout, make sure runtime/cache/state/history docs are not tracked.
if (Test-Path -LiteralPath (Join-Path $RepoRoot '.git')) {
    try {
        $tracked = & git -C $RepoRoot ls-files 2>$null
        if ($LASTEXITCODE -eq 0 -and $tracked) {
            foreach ($t in $tracked) {
                if ($t -match '(^|/)(\.venv|node_modules|target|__pycache__|\.pytest_cache)(/|$)' -or
                    $t -match '(^|/)desk\.exe$' -or
                    $t -match '(^|/)\.dsh/state\.md$' -or
                    $t -match '(^|/)(CHANGELOG|IMPLEMENTATION_LOG|WINDOWS_CONTROL_SKILL_PLAN)\.md$') {
                    Add-Error "unwanted local/history file is tracked: $t"
                }
            }
        }
    }
    catch { }
}

foreach ($w in $warnings) { Write-Host "WARN: $w" -ForegroundColor Yellow }
if ($errors.Count -gt 0) {
    foreach ($e in $errors) { Write-Host "FAIL: $e" -ForegroundColor Red }
    Write-Host ("doctor: {0} error(s), {1} warning(s)" -f $errors.Count, $warnings.Count) -ForegroundColor Red
    exit 1
}
Write-Host ("doctor: OK ({0} warning(s))" -f $warnings.Count)
exit 0
