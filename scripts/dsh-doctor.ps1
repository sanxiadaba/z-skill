#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$DshHome,
    [string]$ProfileName,
    [string]$ProjectRoot
)

# External, read-only DSH live check. It intentionally does not load the gate
# or work plugin; a missing plugin/log is reported as unverified, never OK.
$ErrorActionPreference = 'Stop'
if (-not $DshHome) { $DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' } }
if (-not $ProfileName) { $ProfileName = if ($env:DSH_PROFILE) { $env:DSH_PROFILE } else { 'desktop' } }
if (-not $ProjectRoot) { $ProjectRoot = Split-Path -Parent $PSScriptRoot }

$errors = @()
$warnings = @()
function Add-Error([string]$Message) { $script:errors += $Message }
function Add-Warning([string]$Message) { $script:warnings += $Message }
function Get-Sha256([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

$profileDir = Join-Path (Join-Path $DshHome 'profiles') $ProfileName
$profilePackage = Join-Path $profileDir 'package.json'
$profilePatch = Join-Path $profileDir 'cordis.patch.yml'
$directPlugin = Join-Path $ProjectRoot 'dsh\work-always-on'
$personalizePlugin = Join-Path $ProjectRoot 'dsh\personalize'
$skillFile = Join-Path $ProjectRoot 'skills\work\SKILL.md'
$gateFile = Join-Path $ProjectRoot '.dsh\gate.json'

Write-Output "DSH live doctor (read-only external check)"
Write-Output "DSH_HOME=$DshHome"
Write-Output "profile=$profileDir"
Write-Output "project=$ProjectRoot"

# Read the running installation's manifest through its ASAR-aware runtime.
$runtimeVersion = $null
if ($env:DSH_NODE_EXECUTABLE -and $env:DSH_INSTALL_DIR) {
    try {
        $start = [System.Diagnostics.ProcessStartInfo]::new($env:DSH_NODE_EXECUTABLE)
        $start.ArgumentList.Add('-e')
        $start.ArgumentList.Add("process.stdout.write(JSON.parse(require('node:fs').readFileSync(process.env.ZSKILL_DSH_PKG,'utf8')).version)")
        $start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
        $start.Environment['ZSKILL_DSH_PKG'] = Join-Path $env:DSH_INSTALL_DIR 'package.json'
        $start.UseShellExecute = $false
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        $proc = [System.Diagnostics.Process]::Start($start)
        $outVersion = $proc.StandardOutput.ReadToEnd().Trim()
        $errVersion = $proc.StandardError.ReadToEnd()
        $proc.WaitForExit()
        if ($proc.ExitCode -eq 0 -and $outVersion -match '^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$') { $runtimeVersion = $outVersion }
        else { Add-Warning "runtime version read failed: $errVersion" }
    }
    catch { Add-Warning "runtime version unverified: $($_.Exception.Message)" }
}
else { Add-Warning 'DSH_NODE_EXECUTABLE/DSH_INSTALL_DIR unavailable; runtime version unverified' }
Write-Output ("runtime=" + ($(if ($runtimeVersion) { $runtimeVersion } else { 'UNVERIFIED' })))

# Profile package: dependencies + enabled bundles + actual link targets.
$profileManifest = $null
if (Test-Path -LiteralPath $profilePackage) {
    try { $profileManifest = Get-Content -LiteralPath $profilePackage -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch { Add-Error "profile package is not valid JSON: $profilePackage" }
}
else { Add-Error "profile package missing: $profilePackage" }
if ($profileManifest) {
    $bundles = @($profileManifest.dsh.profile.bundles)
    $deps = @{}
    if ($profileManifest.dependencies) {
        foreach ($prop in $profileManifest.dependencies.PSObject.Properties) { $deps[$prop.Name] = [string]$prop.Value }
    }
    foreach ($bundle in @('@local/zskill-work-always-on', '@local/zskill-personalize')) {
        if ($bundles -notcontains $bundle) { Add-Error "bundle not enabled in profile: $bundle" }
        if (-not $deps.ContainsKey($bundle)) { Add-Error "dependency missing in profile: $bundle"; continue }
        $spec = $deps[$bundle]
        $resolved = $null
        if ($spec -match '^(?:link:|file:)(.+)$') {
            $candidate = $Matches[1]
            if (-not [System.IO.Path]::IsPathRooted($candidate)) { $candidate = Join-Path $profileDir $candidate }
            $resolved = [System.IO.Path]::GetFullPath($candidate)
        }
        if (-not $resolved -or -not (Test-Path -LiteralPath $resolved -PathType Container)) {
            Add-Error "profile dependency does not resolve to a real directory: $bundle ($spec)"
            continue
        }
        $installedManifest = Join-Path $resolved 'package.json'
        if (-not (Test-Path -LiteralPath $installedManifest)) { Add-Error "installed package manifest missing: $installedManifest"; continue }
        try {
            $actualName = (Get-Content -LiteralPath $installedManifest -Raw -Encoding UTF8 | ConvertFrom-Json).name
            if ($actualName -ne $bundle) { Add-Error "dependency path package mismatch: $bundle -> $actualName" }
        }
        catch { Add-Error "cannot parse installed package manifest: $installedManifest" }
    }
    $patchHash = Get-Sha256 $profilePatch
    Write-Output "profilePackageSha256=$(Get-Sha256 $profilePackage)"
    Write-Output "profilePatchSha256=$patchHash"
}

# Gate + plan/review hashes (the same bindings the gate reads fresh).
$gate = $null
if (Test-Path -LiteralPath $gateFile) {
    try {
        $gate = Get-Content -LiteralPath $gateFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($gate.status -ne 'active') { Add-Error "gate status is not active: $($gate.status)" }
        $planPath = Join-Path $ProjectRoot ([string]$gate.plan.path)
        $planHash = Get-Sha256 $planPath
        if (-not $planHash) { Add-Error "gate plan missing: $planPath" }
        elseif ($planHash -ne ([string]$gate.plan.sha256).ToLowerInvariant()) { Add-Error 'gate plan hash does not match current .dsh/plan.md' }
        $reviewAgents = @{}
        $reviewAngles = @{}
        $reviewPaths = @{}
        $reviewEntries = @($gate.planReviews)
        foreach ($review in $reviewEntries) {
            $reviewPath = Join-Path $ProjectRoot ([string]$review.path)
            $reviewHash = Get-Sha256 $reviewPath
            if ($reviewHash -ne ([string]$review.sha256).ToLowerInvariant()) { Add-Error "review file hash mismatch: $($review.path)" }
            if ($planHash -and ([string]$review.reviewedPlanSha256).ToLowerInvariant() -ne $planHash) { Add-Error "review not bound to current plan: $($review.path)" }
            if ($review.verdict -ne 'PASS') { Add-Error "review verdict is not PASS: $($review.path)" }
            if ($review.path) { $reviewPaths[([string]$review.path).Trim().ToLowerInvariant()] = $true }
            foreach ($reviewer in @($review.reviewers)) {
                if ($reviewer.agent) { $reviewAgents[([string]$reviewer.agent).Trim().ToLowerInvariant()] = $true }
                if ($reviewer.angle) { $reviewAngles[([string]$reviewer.angle).Trim().ToLowerInvariant()] = $true }
            }
        }
        if ($gate.tier -eq 'L2') {
            if ($reviewEntries.Count -lt 2) { Add-Error 'L2 gate has fewer than two review entries' }
            if ($reviewAgents.Count -lt 2) { Add-Error 'L2 gate has fewer than two distinct reviewer agents' }
            if ($reviewAngles.Count -lt 2) { Add-Error 'L2 gate has fewer than two distinct review angles' }
            if ($reviewPaths.Count -lt 2) { Add-Error 'L2 gate review entries must point at two distinct review files' }
        }
        if ($gate.tier -eq 'L1' -and $gate.scope -ne 'project') { Add-Error 'L1 gate cannot use project+dsh scope (configuration must be L2)' }
        if ($gate.tier -notin @('L1', 'L2')) { Add-Error "unknown gate tier: $($gate.tier)" }
        Write-Output ("gate=active tier=$($gate.tier) scope=$($gate.scope) planSha256=$planHash")
    }
    catch { Add-Error "cannot parse gate.json: $($_.Exception.Message)" }
}
else { Add-Error "task gate missing: $gateFile" }

# Live gate build: latest gate-applied record must be from the current source,
# the running DSH version, and a process that still exists.
$gateLog = Join-Path $DshHome 'zskill\logs\gate.jsonl'
$gateRecords = @()
if (Test-Path -LiteralPath $gateLog) {
    foreach ($line in Get-Content -LiteralPath $gateLog -Encoding UTF8) {
        if (-not $line.Trim()) { continue }
        try { $gateRecords += ($line | ConvertFrom-Json) } catch { Add-Warning 'gate log contains an unparsable line' }
    }
}
$applied = @($gateRecords | Where-Object { $_.event -eq 'gate-applied' })
$liveApplied = @($applied | Where-Object {
    $_.build -and $_.build.pid -and
    (-not $runtimeVersion -or $_.build.dsh -eq $runtimeVersion) -and
    (Get-Process -Id ([int]$_.build.pid) -ErrorAction SilentlyContinue)
})
if ($applied.Count -eq 0) { Add-Error "NO gate-applied evidence in $gateLog" }
elseif ($liveApplied.Count -eq 0) { Add-Error "NO gate-applied record from a live process at the running DSH version ($runtimeVersion); old/test-process records do not count" }
else {
    $ignored = $applied.Count - $liveApplied.Count
    if ($ignored -gt 0) { Write-Output "ignoredGateAppliedRecords=$ignored (dead pid, other runtime, or test process)" }
    $latest = $liveApplied | Sort-Object { [DateTimeOffset]::Parse($_.time) } | Select-Object -Last 1
    $actualGateHash = Get-Sha256 (Join-Path $directPlugin 'gate.js')
    if ($latest.build.sourceSha256 -ne $actualGateHash) { Add-Error "gate loaded build is stale: log=$($latest.build.sourceSha256) file=$actualGateHash" }
    if ($runtimeVersion -and $latest.build.dsh -ne $runtimeVersion) { Add-Error "gate build recorded dsh=$($latest.build.dsh), runtime=$runtimeVersion" }
    if (-not (Get-Process -Id ([int]$latest.build.pid) -ErrorAction SilentlyContinue)) { Add-Error "gate log pid $($latest.build.pid) is not running" }
    Write-Output ("gateLoadedBuild={0} dsh={1} pid={2} at={3}" -f $latest.build.sourceSha256, $latest.build.dsh, $latest.build.pid, $latest.time)
    $blocks = @($gateRecords | Where-Object { $_.decision -eq 'block' }).Count
    $allows = @($gateRecords | Where-Object { $_.decision -eq 'allow' }).Count
    Write-Output "gateDecisions: allow=$allows block=$blocks"
}

# Live work injection build: latest injection must match current index.js and SKILL.md.
$injectionLog = Join-Path $DshHome 'work-always-on\injections.jsonl'
$injections = @()
if (Test-Path -LiteralPath $injectionLog) {
    foreach ($line in Get-Content -LiteralPath $injectionLog -Encoding UTF8) {
        if (-not $line.Trim()) { continue }
        try { $injections += ($line | ConvertFrom-Json) } catch { Add-Warning 'injection log contains an unparsable line' }
    }
}
$injected = @($injections | Where-Object { $_.event -eq 'injected' })
if ($injected.Count -eq 0) { Add-Error "NO injected evidence in $injectionLog" }
else {
    $latestInjection = $injected | Sort-Object { [DateTimeOffset]::Parse($_.time) } | Select-Object -Last 1
    $actualIndexHash = Get-Sha256 (Join-Path $directPlugin 'index.js')
    $actualSkillHash = Get-Sha256 $skillFile
    $skillBytes = if (Test-Path -LiteralPath $skillFile) { (Get-Item -LiteralPath $skillFile).Length } else { $null }
    if ($latestInjection.build.sourceSha256 -ne $actualIndexHash) { Add-Error "work injection loaded build is stale: log=$($latestInjection.build.sourceSha256) file=$actualIndexHash" }
    if ($latestInjection.sha256 -ne $actualSkillHash) { Add-Error "injected work skill hash is stale: log=$($latestInjection.sha256) file=$actualSkillHash" }
    if ($latestInjection.bytes -ne $skillBytes) { Add-Error "injected work skill byte count is stale: log=$($latestInjection.bytes) file=$skillBytes" }
    if (-not (Get-Process -Id ([int]$latestInjection.build.pid) -ErrorAction SilentlyContinue)) { Add-Error "injection log pid $($latestInjection.build.pid) is not running" }
    Write-Output ("workInjectionBuild={0} skillSha256={1} bytes={2} pid={3} session={4} at={5}" -f $latestInjection.build.sourceSha256, $latestInjection.sha256, $latestInjection.bytes, $latestInjection.build.pid, $latestInjection.sessionId, $latestInjection.time)
}

# Current session's effective model/permission selection, if the active
# session is exposed by the Session projection cache.
if ($env:DSH_SESSION_ID) {
    $cache = Join-Path $DshHome ("storages\session_projcache\sessions\{0}.json" -f $env:DSH_SESSION_ID)
    if (Test-Path -LiteralPath $cache) {
        try {
            $cached = Get-Content -LiteralPath $cache -Raw -Encoding UTF8 | ConvertFrom-Json
            $model = $cached.record.rows.modelSelection.val.lastUsed
            $perm = $cached.record.rows.permissions.val
            Write-Output ("sessionModel={0}/{1} sessionPermission={2}/{3}" -f $model.provider, $model.model, $perm.sandbox, $perm.approval)
        }
        catch { Add-Warning "session projection cache unreadable: $($_.Exception.Message)" }
    }
    else { Add-Warning 'session projection cache missing; effective session selection unverified' }
}

if ($warnings.Count) { foreach ($warning in $warnings) { Write-Output "WARN: $warning" } }
if ($errors.Count) {
    foreach ($errorItem in $errors) { Write-Output "FAIL: $errorItem" }
    Write-Output ("RESULT: FAIL ({0} error(s), {1} warning(s))" -f $errors.Count, $warnings.Count)
    exit 1
}
Write-Output ("RESULT: VERIFIED ({0} warning(s))" -f $warnings.Count)
exit 0
