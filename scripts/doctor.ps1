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
    'scripts\dsh-doctor.ps1',
    'scripts\zskill-common.ps1',
    'skills\work\SKILL.md',
    'skills\work\references\design.md',
    'skills\work\references\audit.md',
    'skills\work\references\evolution.md',
    'skills\work\references\dsh.md',
    'skills\work\references\facts.md',
    'skills\work\scripts\facts.mjs',
    'skills\work\tests\facts.test.mjs',
    'skills\work\tests\contract.test.mjs',
    'skills\work\templates\state.md',
    'skills\work\templates\project-AGENTS.md',
    'dsh\work-always-on\package.json',
    'dsh\work-always-on\index.js',
    'dsh\work-always-on\gate.js',
    'dsh\work-always-on\cordis.patch.yml',
    'dsh\work-always-on\README.md',
    'dsh\work-always-on\test\gate.test.mjs',
    'dsh\work-always-on\test\index.test.mjs',
    'dsh\personalize\package.json',
    'dsh\personalize\failover.js',
    'dsh\personalize\cordis.patch.yml',
    'dsh\personalize\README.md',
    'evolution\LEDGER.md',
    'evolution\events\E-2026-12-19-01.md'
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
        Add-Warning "rules/AGENTS.md is $bytes bytes / $lineCount lines; keep the always-on layer short and move details into work SKILL.md (not a hard failure)"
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

# work 是唯一常驻内核：体积是硬预算，六节与按需参考是结构契约。
$workKernel = Join-Path $RepoRoot 'skills\work\SKILL.md'
if (Test-Path -LiteralPath $workKernel) {
    $workBytes = (Get-Item -LiteralPath $workKernel).Length
    if ($workBytes -gt 10000) { Add-Error "skills/work/SKILL.md is $workBytes bytes, over the hard 10,000-byte work kernel budget" }
    $workText = Get-Content -LiteralPath $workKernel -Raw -Encoding UTF8
    $workSections = [regex]::Matches($workText, '(?m)^## [1-6]\. ')
    if ($workSections.Count -ne 6) { Add-Error "skills/work/SKILL.md must have six numbered kernel sections (found $($workSections.Count))" }
    foreach ($reference in @('design.md', 'audit.md', 'evolution.md', 'dsh.md', 'facts.md')) {
        if ($workText -notmatch [regex]::Escape($reference)) { Add-Error "skills/work/SKILL.md does not route to references/$reference" }
    }
}

$manifestChecks = @(
    @{ Path = 'dsh\work-always-on\package.json'; Name = '@local/zskill-work-always-on'; Exports = @('index.js', 'gate.js') },
    @{ Path = 'dsh\personalize\package.json'; Name = '@local/zskill-personalize'; Exports = @('failover.js') }
)
foreach ($check in $manifestChecks) {
    $manifestPath = Join-Path $RepoRoot $check.Path
    if (-not (Test-Path -LiteralPath $manifestPath)) { continue }
    try {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($manifest.name -ne $check.Name) { Add-Error "unexpected package name in $($check.Path): $($manifest.name) (expected $($check.Name))" }
        if (-not $manifest.engines -or -not $manifest.engines.dsh) { Add-Error "missing engines.dsh in $($check.Path)" }
        if (-not $manifest.dsh -or -not $manifest.dsh.bundle -or -not $manifest.dsh.bundle.patch) { Add-Error "missing dsh.bundle.patch in $($check.Path)" }
        foreach ($exportFile in $check.Exports) {
            $target = Join-Path (Split-Path -Parent $manifestPath) $exportFile
            if (-not (Test-Path -LiteralPath $target)) { Add-Error "manifest export/file missing: $($check.Path) -> $exportFile" }
        }
    }
    catch { Add-Error "cannot parse manifest $($check.Path): $($_.Exception.Message)" }
}

$pluginPatch = Join-Path $RepoRoot 'dsh\work-always-on\cordis.patch.yml'
if (Test-Path -LiteralPath $pluginPatch) {
    $patchText = Get-Content -LiteralPath $pluginPatch -Raw -Encoding UTF8
    if ($patchText -notmatch 'id:\s*work-always-on' -or $patchText -notmatch 'id:\s*zskill-gate') {
        Add-Error 'dsh/work-always-on/cordis.patch.yml must insert both work-always-on and zskill-gate rows'
    }
}

# 旧实现/旧说法的回归保护：这些说法与现行两层架构冲突。
$obsoleteClaims = @(
    'tool-guards.jsonl',
    'activation=unknown',
    'allow/inherit/block',
    '不自动复盘并改写规则',
    '必须是四词之一',
    '只允许一个最小 Host 激活插件',
    '不做跨机'
)
$claimFiles = @('README.md', 'COMPARISON.md', 'skills\work\SKILL.md', 'skills\work\templates\state.md', 'dsh\work-always-on\README.md', 'dsh\work-always-on\locale\en.json', 'dsh\work-always-on\locale\zh.json')
foreach ($rel in $claimFiles) {
    $file = Join-Path $RepoRoot $rel
    if (-not (Test-Path -LiteralPath $file)) { continue }
    $text = Get-Content -LiteralPath $file -Raw -Encoding UTF8
    foreach ($claim in $obsoleteClaims) {
        if ($text.Contains($claim)) { Add-Error "obsolete behavior claim '$claim' remains in $rel" }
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
    if ($rel -match '(^|\\)(\.git|\.dsh|\.venv|node_modules|target|__pycache__|\.pytest_cache)(\\|$)') { continue }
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
