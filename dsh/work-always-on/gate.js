/**
 * zskill-gate - project task-gate tool guard.
 *
 * The authority for a write is the project's `.dsh/gate.json`, read fresh on
 * every tool call.  Nothing in this module depends on the work activation
 * layer, on the work injection having happened, or on an in-memory
 * "activated" state.
 *
 * This is a reminder gate, not a security boundary.  It cannot verify that
 * an authorization is genuine, that a reviewer is independent, or that a
 * review was produced by a different agent.  Gate, plan, review and
 * brainstorm files are writable by the same author the gate is reminding.
 * Active-gate-only: a project with no active task gate (no gate file, or a
 * valid draft/done/inactive gate) is unmanaged; ordinary tool calls are
 * allowed and no read-only shell classification is attempted.  Active gates
 * are fully evaluated, and corrupt/unreadable/unknown gates, bad bindings or
 * an unresolvable root session fail closed.
 */
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse as parsePath,
  resolve,
  sep,
} from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'zskill-gate'
export const inject = ['tools']

const PLUGIN = 'zskill-gate'
const IS_WINDOWS = process.platform === 'win32'
const READ_ONLY_TOOLS = new Set([
  'read',
  'read_image',
  'glob',
  'grep',
  'list_agents',
  'list_subagent_models',
  'get_goal',
  'schedule_list',
  'schedule_view',
  'job_list',
  'job_output',
  'cordis_inspect',
  'load_workspace_dependencies',
  'web_fetch',
  'web_search',
  'skill',
  'team_task_list',
  'team_task_get',
])
const COORDINATION_TOOLS = new Set([
  'ask_user_question',
  'wait_agent',
  'todo_write',
  'create_goal',
  'update_goal',
  'send_message',
  'subagent',
  'subagent_fork',
  'workflow',
  'job_kill',
])
const SHELL_TOOLS = new Set(['pwsh', 'bash', 'shell', 'sh', 'zsh'])
const PLUGIN_MANAGER_READ_ACTIONS = new Set([
  'list_plugins',
  'list_bundles',
  'list_version_exemptions',
])
// Only these tools have a static target model.  Every other gated tool is
// targetless and resolves its project through the root-session binding.
const TARGET_TOOLS = new Set(['write', 'edit', 'apply_patch', 'delete', 'move', 'present'])
const FILE_TARGET_KEYS = {
  write: ['file_path', 'path', 'filePath'],
  edit: ['file_path', 'path', 'filePath'],
  delete: ['path', 'source', 'destination', 'from', 'to'],
  move: ['path', 'source', 'destination', 'from', 'to'],
}
const PROTECTED_DIRS = ['skills', 'rules', 'evolution', 'dsh', '.github', 'templates']
const PROTECTED_FILES = ['README.md', 'package.json', 'cordis.patch.yml']

/* --------------------------------------------------------------------------
 * Build identity, computed once at module load.
 * ------------------------------------------------------------------------ */

const MODULE_PATH = fileURLToPath(import.meta.url)

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function readPackageMetadata() {
  try {
    const value = JSON.parse(readFileSync(join(dirname(MODULE_PATH), 'package.json'), 'utf8'))
    return value !== null && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

function readModuleSourceHash() {
  try {
    return sha256Hex(readFileSync(MODULE_PATH))
  } catch {
    return null
  }
}

function detectDshVersion() {
  const candidates = []
  const installDir = process.env.DSH_INSTALL_DIR
  if (typeof installDir === 'string' && installDir.trim() !== '') {
    candidates.push(join(installDir, 'package.json'))
  }
  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidates.push(join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'))
  }
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(readFileSync(candidate, 'utf8'))
      if (typeof value?.version === 'string') return value.version
    } catch {
      // try the next installation candidate
    }
  }
  return null
}

const PACKAGE_METADATA = readPackageMetadata()

export const build = Object.freeze({
  package: typeof PACKAGE_METADATA.name === 'string' ? PACKAGE_METADATA.name : null,
  version: typeof PACKAGE_METADATA.version === 'string' ? PACKAGE_METADATA.version : null,
  entry: MODULE_PATH,
  sourceSha256: readModuleSourceHash(),
  dsh: detectDshVersion(),
  pid: process.pid,
  processStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
})

/* --------------------------------------------------------------------------
 * Locations and path helpers.  DSH_HOME is read on every call so that tests
 * (and a process whose environment is set late) see the current value.
 * ------------------------------------------------------------------------ */

export function resolveDshHome() {
  const configured = process.env.DSH_HOME
  const raw =
    typeof configured === 'string' && configured.trim() !== ''
      ? configured.trim()
      : join(homedir(), '.dsh')
  return resolve(raw)
}

export function resolveGateLogPath() {
  return join(resolveDshHome(), 'zskill', 'logs', 'gate.jsonl')
}

function safeRealpath(path) {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function pathKey(path) {
  const absolute = resolve(path)
  return IS_WINDOWS ? absolute.toLowerCase() : absolute
}

/** True when `target` is `root` itself or lies below it. */
function within(root, target) {
  const rootKey = pathKey(root)
  const targetKey = pathKey(target)
  if (targetKey === rootKey) return true
  const prefix = rootKey.endsWith(sep) ? rootKey : `${rootKey}${sep}`
  return targetKey.startsWith(prefix)
}

function strictlyWithin(root, target) {
  return within(root, target) && pathKey(root) !== pathKey(target)
}

function samePath(a, b) {
  return pathKey(a) === pathKey(b)
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function normalizeHash(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return /^[0-9a-f]{64}$/i.test(trimmed) ? trimmed.toLowerCase() : null
}

function uniquePaths(paths) {
  const seen = new Set()
  const result = []
  for (const path of paths) {
    const key = pathKey(path)
    if (!seen.has(key)) {
      seen.add(key)
      result.push(path)
    }
  }
  return result
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function gateEntryPresent(directory) {
  try {
    lstatSync(join(directory, '.dsh', 'gate.json'))
    return true
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false
    return true
  }
}

/**
 * Roots that can never act as a project gate owner: the user's home and its
 * ancestors, DSH_HOME and its ancestors, anything inside DSH_HOME (profiles,
 * installed bundles, user-level state), and a filesystem root.
 */
function isExcludedProjectRoot(root) {
  if (typeof root !== 'string' || !isAbsolute(root)) return true
  const absolute = resolve(root)
  if (pathKey(absolute) === pathKey(parsePath(absolute).root)) return true
  const home = safeRealpath(homedir())
  const dshHome = safeRealpath(resolveDshHome())
  if (within(absolute, home)) return true // root === home or an ancestor of home
  if (within(absolute, dshHome)) return true // root === DSH_HOME or an ancestor of it
  if (within(dshHome, absolute)) return true // root is inside DSH_HOME
  return false
}

/**
 * The directory R such that the target is strictly inside R/.dsh (using the
 * outermost `.dsh` component).  Returns null when the target is not inside a
 * `.dsh` directory or is the `.dsh` directory itself.
 */
function rawDshContainer(target) {
  const absolute = resolve(target)
  const { root } = parsePath(absolute)
  const parts = absolute.slice(root.length).split(sep).filter(Boolean)
  let index = -1
  for (let i = 0; i < parts.length; i += 1) {
    const part = IS_WINDOWS ? parts[i].toLowerCase() : parts[i]
    if (part === '.dsh') {
      index = i
      break
    }
  }
  if (index < 0 || index === parts.length - 1) return null
  if (index === 0) return root
  return join(root, ...parts.slice(0, index))
}

/**
 * A real project `.dsh` container: not DSH_HOME or one of its ancestors, not
 * home, and not the user-level `.dsh` directory itself.  The directory must
 * exist; a `.dsh` folder created under a not-yet-existing path does not get
 * the exemption.
 */
function dshContainerFor(target) {
  const root = rawDshContainer(target)
  if (root === null) return null
  if (isExcludedProjectRoot(root)) return null
  if (!isDirectory(root)) return null
  const dshDir = join(root, '.dsh')
  const userDshHome = safeRealpath(resolveDshHome())
  // The `.dsh` folder overlaps the user-level DSH_HOME (either side).
  if (within(dshDir, userDshHome) || within(userDshHome, dshDir)) return null
  return root
}

/* --------------------------------------------------------------------------
 * Tool classification and target extraction.
 * ------------------------------------------------------------------------ */

function argumentsRecord(args) {
  if (isRecord(args)) return args
  if (typeof args === 'string') {
    try {
      const parsed = JSON.parse(args)
      return isRecord(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * 'read' and 'coord' are allowlisted without a task gate; everything else,
 * including unknown tools, is 'gate'.
 */
export function classifyTool(tool, args) {
  if (typeof tool !== 'string' || tool === '') return 'gate'
  if (READ_ONLY_TOOLS.has(tool)) return 'read'
  if (tool === 'plugin_manager') {
    const record = argumentsRecord(args)
    if (record !== null && PLUGIN_MANAGER_READ_ACTIONS.has(record.action)) return 'read'
  }
  if (COORDINATION_TOOLS.has(tool)) return 'coord'
  return 'gate'
}

/**
 * Parse every Add/Update/Delete/Move target from an apply_patch input.  Any
 * malformed target marker makes the whole parse fail closed ([]).
 */
export function parseApplyPatchTargets(input) {
  if (typeof input !== 'string') return []
  const targets = []
  for (const rawLine of input.split(/\r?\n/)) {
    const match = /^\*\*\* (Add File|Update File|Delete File|Move to):(.*)$/.exec(rawLine)
    if (match === null) continue
    const value = match[2].trim()
    if (value === '') return []
    targets.push(value)
  }
  return targets
}

/**
 * Return every raw target for a target-bearing tool, or null when the tool
 * has no resolvable target (the guard treats null as fail-closed).
 */
export function extractTargets(tool, args) {
  const record = argumentsRecord(args)
  if (record === null) return null

  if (tool === 'apply_patch') {
    if (typeof record.input !== 'string') return null
    const targets = parseApplyPatchTargets(record.input)
    return targets.length > 0 ? [...new Set(targets)] : null
  }

  if (tool === 'present') {
    if (!Array.isArray(record.files) || record.files.length === 0) return null
    const targets = []
    for (const file of record.files) {
      if (!isRecord(file) || !nonEmptyString(file.path)) return null
      targets.push(file.path)
    }
    return [...new Set(targets)]
  }

  const keys = FILE_TARGET_KEYS[tool]
  if (keys === undefined) return null
  const targets = []
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue
    const value = record[key]
    if (typeof value !== 'string' || value.trim() === '') return null
    targets.push(value)
  }
  return targets.length > 0 ? [...new Set(targets)] : null
}

/* --------------------------------------------------------------------------
 * Target resolution.
 * ------------------------------------------------------------------------ */

class GateError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}

/**
 * Reject any symlink or junction component in the target path.  Missing
 * components are allowed (they will be created); they are checked when the
 * deepest existing ancestor is canonicalized.
 */
function rejectSymlinkComponents(absolutePath) {
  const { root } = parsePath(absolutePath)
  let current = root
  for (const part of absolutePath.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part)
    let stats
    try {
      stats = lstatSync(current)
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) break
      throw new GateError(`cannot inspect target path ${current}: ${errorMessage(error)}`, 'TARGET_INVALID')
    }
    if (stats.isSymbolicLink()) {
      throw new GateError(
        `target path contains a symlink or junction component: ${current}`,
        'TARGET_SYMLINK',
      )
    }
  }
}

/**
 * Resolve one raw target to a canonical absolute path.  Relative targets use
 * only the supplied session cwd; process.cwd is never consulted.
 */
export function resolveTargetPath(raw, cwd) {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.includes('\0')) {
    throw new GateError('target path is empty or invalid', 'TARGET_INVALID')
  }
  const base =
    typeof cwd === 'string' && cwd.trim() !== '' && isAbsolute(cwd) ? resolve(cwd) : null

  let absolute
  if (isAbsolute(raw)) {
    absolute = resolve(raw)
  } else if (base !== null) {
    absolute = resolve(base, raw)
  } else {
    throw new GateError('relative target has no absolute session cwd', 'TARGET_CWD_MISSING')
  }

  rejectSymlinkComponents(absolute)

  const name = basename(absolute)
  let ancestor = dirname(absolute)
  const missingParts = []
  for (;;) {
    let stats
    try {
      stats = statSync(ancestor)
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        const up = dirname(ancestor)
        if (up === ancestor) {
          throw new GateError(`target has no existing ancestor: ${absolute}`, 'TARGET_INVALID')
        }
        missingParts.unshift(basename(ancestor))
        ancestor = up
        continue
      }
      throw new GateError(
        `cannot inspect target parent ${ancestor}: ${errorMessage(error)}`,
        'TARGET_INVALID',
      )
    }
    if (!stats.isDirectory()) {
      throw new GateError(`target parent is not a directory: ${ancestor}`, 'TARGET_INVALID')
    }
    break
  }

  const realAncestor = realpathSync(ancestor)
  let canonical = join(realAncestor, ...missingParts, name)
  try {
    const stats = lstatSync(absolute)
    if (stats.isSymbolicLink()) {
      throw new GateError(
        `target path contains a symlink or junction component: ${absolute}`,
        'TARGET_SYMLINK',
      )
    }
    canonical = realpathSync(absolute)
  } catch (error) {
    if (error instanceof GateError) throw error
    if (!(error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))) {
      throw new GateError(`cannot resolve target ${absolute}: ${errorMessage(error)}`, 'TARGET_INVALID')
    }
  }
  return canonical
}

function sessionCwd(execution) {
  const hostCwd = execution?.host?.cwd
  if (nonEmptyString(hostCwd) && isAbsolute(hostCwd)) return hostCwd
  const headerCwd = execution?.agent?.session?.header?.cwd
  if (nonEmptyString(headerCwd) && isAbsolute(headerCwd)) return headerCwd
  return null
}

/**
 * Walk up from the target to the nearest non-excluded project root that has
 * `.dsh/gate.json`.  The target's own cwd is never used to choose a project.
 */
function findGateProject(target) {
  let directory = dirname(target)
  if (isDirectory(target)) directory = target
  for (;;) {
    if (gateEntryPresent(directory) && !isExcludedProjectRoot(directory)) {
      return directory
    }
    const up = dirname(directory)
    if (up === directory) return null
    directory = up
  }
}

/* --------------------------------------------------------------------------
 * Session bindings.  The binding is only a locator for the root session's
 * current project gate; it is not a permission credential.  Only this module
 * writes it (never the agent).
 * ------------------------------------------------------------------------ */

function isSafeSessionId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)
}

function rootBindingPath(rootSessionId) {
  return join(resolveDshHome(), 'zskill', 'session-bindings', `${rootSessionId}.json`)
}

function writeRootBinding(rootSessionId, projectRoot) {
  if (!isSafeSessionId(rootSessionId)) return false
  try {
    const file = rootBindingPath(rootSessionId)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(
      file,
      `${JSON.stringify({
        projectRoot,
        rootSessionId,
        at: new Date().toISOString(),
        source: 'zskill-gate',
      })}\n`,
      'utf8',
    )
    return true
  } catch {
    return false
  }
}

/**
 * When an in-project target resolves a project whose gate is schema 2 and
 * active, record the root session's binding so later targetless tools (shell,
 * schedule_*, plugin_manager writes, unknown tools) and DSH/profile targets
 * can locate the same gate.  Binding write failures are swallowed.
 */
function maybeBindActiveGate(rootSessionId, projectRoot) {
  if (!isSafeSessionId(rootSessionId)) return false
  try {
    const gatePath = join(projectRoot, '.dsh', 'gate.json')
    const realGate = realpathSync(gatePath)
    if (!within(projectRoot, realGate)) return false
    const gate = JSON.parse(readFileSync(gatePath, 'utf8'))
    if (!isRecord(gate) || gate.schema !== 2 || gate.status !== 'active') return false
    return writeRootBinding(rootSessionId, projectRoot)
  } catch {
    return false
  }
}

function readRootBinding(rootSessionId) {
  if (!isSafeSessionId(rootSessionId)) {
    return {
      ok: false,
      absent: false,
      reason: 'root session id is not usable for a binding',
      missing: 'binding',
    }
  }
  let text
  try {
    text = readFileSync(rootBindingPath(rootSessionId), 'utf8')
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return {
        ok: false,
        absent: true,
        reason: `no root-session binding at ${rootBindingPath(rootSessionId)}`,
        missing: 'binding',
      }
    }
    return {
      ok: false,
      absent: false,
      reason: `cannot read root-session binding at ${rootBindingPath(rootSessionId)}: ${errorMessage(error)}`,
      missing: 'binding',
    }
  }
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return {
      ok: false,
      absent: false,
      reason: 'root-session binding is not valid JSON',
      missing: 'binding',
    }
  }
  if (!isRecord(data)) {
    return {
      ok: false,
      absent: false,
      reason: 'root-session binding is not a JSON object',
      missing: 'binding',
    }
  }
  if (typeof data.rootSessionId === 'string' && data.rootSessionId !== rootSessionId) {
    return {
      ok: false,
      absent: false,
      reason: 'root-session binding belongs to another session',
      missing: 'binding',
    }
  }

  const candidates = []
  if (data.projectRoot !== undefined) candidates.push(data.projectRoot)
  if (Array.isArray(data.candidates)) {
    for (const candidate of data.candidates) {
      candidates.push(isRecord(candidate) ? candidate.projectRoot : candidate)
    }
  }
  if (candidates.length === 0) {
    return {
      ok: false,
      absent: false,
      reason: 'root-session binding has no projectRoot',
      missing: 'binding',
    }
  }

  const unique = []
  for (const candidate of candidates) {
    if (!nonEmptyString(candidate) || !isAbsolute(candidate)) {
      return {
        ok: false,
        absent: false,
        reason: 'root-session binding projectRoot is not an absolute path',
        missing: 'binding',
      }
    }
    if (!unique.some((value) => samePath(value, candidate))) unique.push(candidate)
  }
  if (unique.length === 0) {
    return {
      ok: false,
      absent: false,
      reason: 'root-session binding has no projectRoot',
      missing: 'binding',
    }
  }
  if (unique.length > 1) {
    return {
      ok: false,
      absent: false,
      reason: 'root-session binding has multiple candidate projects',
      missing: 'binding',
    }
  }
  return { ok: true, absent: false, projectRoot: resolve(unique[0]) }
}

/* --------------------------------------------------------------------------
 * Shell gate resolution and conservative read-only shell classification.
 * ------------------------------------------------------------------------ */

/**
 * Classify the gate file at `projectRoot` without evaluating it.  Only a
 * missing file or a parsed object whose status is a non-active string counts
 * as "no active task gate"; every unreadable, malformed or shape-invalid gate
 * is reported separately so callers fail closed instead of treating it as
 * absent.
 */
function inspectGateLifecycle(projectRoot) {
  const gatePath = join(projectRoot, '.dsh', 'gate.json')
  let stats
  try {
    stats = lstatSync(gatePath)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return { state: 'missing', gatePath }
    }
    return { state: 'unreadable', gatePath }
  }
  if (!stats.isFile() && !stats.isSymbolicLink()) return { state: 'unreadable', gatePath }
  let bytes
  try {
    bytes = readFileSync(gatePath)
  } catch {
    return { state: 'unreadable', gatePath }
  }
  let gate
  try {
    gate = JSON.parse(bytes.toString('utf8'))
  } catch {
    return { state: 'invalid', gatePath }
  }
  if (!isRecord(gate) || typeof gate.status !== 'string') return { state: 'invalid', gatePath }
  if (gate.status === 'active') return { state: 'active', gatePath }
  if (gate.status === 'draft' || gate.status === 'inactive' || gate.status === 'done') {
    return { state: 'inactive', gatePath }
  }
  return { state: 'invalid', gatePath }
}

/**
 * Resolve the shell's effective working directory.  An explicit workdir/cwd
 * argument wins (relative values resolve against the session cwd); absent
 * arguments fall back to the session cwd.  Any invalid explicit value fails
 * closed.
 */
function resolveShellEffectiveCwd(execution) {
  const args = argumentsRecord(execution?.arguments)
  const hasWorkdir = args !== null && Object.prototype.hasOwnProperty.call(args, 'workdir')
  const hasCwd = args !== null && Object.prototype.hasOwnProperty.call(args, 'cwd')
  const session = sessionCwd(execution)
  if (!hasWorkdir && !hasCwd) {
    if (!nonEmptyString(session) || !isAbsolute(session)) {
      return { ok: false, reason: 'session cwd is unavailable' }
    }
    try {
      const real = realpathSync(resolve(session))
      if (!statSync(real).isDirectory()) {
        return { ok: false, reason: `session cwd is not a directory: ${session}` }
      }
      return { ok: true, cwd: real }
    } catch (error) {
      return { ok: false, reason: `session cwd cannot be resolved: ${errorMessage(error)}` }
    }
  }
  const raw = hasWorkdir ? args.workdir : args.cwd
  if (typeof raw !== 'string' || raw.trim() === '' || raw.includes('\0')) {
    return { ok: false, reason: 'shell workdir argument is invalid' }
  }
  let base
  if (isAbsolute(raw)) {
    base = resolve(raw)
  } else if (nonEmptyString(session) && isAbsolute(session)) {
    base = resolve(session, raw)
  } else {
    return { ok: false, reason: 'relative shell workdir has no session cwd' }
  }
  try {
    const real = realpathSync(base)
    if (!statSync(real).isDirectory()) {
      return { ok: false, reason: `shell workdir is not a directory: ${base}` }
    }
    return { ok: true, cwd: real }
  } catch (error) {
    return { ok: false, reason: `shell workdir cannot be resolved: ${errorMessage(error)}` }
  }
}

function findGateProjectFromDirectory(directory) {
  let current
  try {
    current = realpathSync(directory)
    if (!statSync(current).isDirectory()) return null
  } catch {
    return null
  }
  for (;;) {
    if (gateEntryPresent(current) && !isExcludedProjectRoot(current)) {
      return current
    }
    const up = dirname(current)
    if (up === current) return null
    current = up
  }
}

/* --------------------------------------------------------------------------
 * Gate evaluation.
 * ------------------------------------------------------------------------ */

function resolveFileWithinProject(root, raw) {
  if (!nonEmptyString(raw)) return { ok: false, reason: 'invalid' }
  const absolute = isAbsolute(raw) ? resolve(raw) : resolve(root, raw)
  if (!strictlyWithin(root, absolute)) return { ok: false, reason: 'outside' }
  let real
  try {
    real = realpathSync(absolute)
  } catch {
    return { ok: false, reason: 'missing' }
  }
  if (!strictlyWithin(root, real)) return { ok: false, reason: 'outside' }
  try {
    if (!statSync(real).isFile()) return { ok: false, reason: 'not-file' }
  } catch {
    return { ok: false, reason: 'missing' }
  }
  return { ok: true, file: real }
}

function isFrameworkProject(root) {
  try {
    return statSync(join(root, 'skills', 'work', 'SKILL.md')).isFile()
  } catch {
    return false
  }
}

function isProtectedTarget(root, target) {
  if (!within(root, target)) return false
  const relative = target.slice(pathKey(root).length).replace(/^[\\/]+/, '')
  if (relative === '') return false
  const parts = relative.split(sep).filter(Boolean)
  if (parts.length === 0) return false
  const normalize = (value) => (IS_WINDOWS ? value.toLowerCase() : value)
  if (PROTECTED_DIRS.some((dir) => normalize(dir) === normalize(parts[0]))) return true
  if (parts.length === 1) {
    return PROTECTED_FILES.some((file) => normalize(file) === normalize(parts[0]))
  }
  return false
}

function brainstormIsComplete(entry) {
  if (!isRecord(entry)) return false
  if (!nonEmptyString(entry.decision)) return false
  if (!nonEmptyString(entry.counterexample)) return false
  for (const key of ['agents', 'angles', 'alternatives', 'evidence']) {
    const value = entry[key]
    if (!Array.isArray(value) || value.length === 0) return false
    if (!value.every(nonEmptyString)) return false
  }
  return true
}

/**
 * Evaluate the project gate at `projectRoot` for `targets`.
 *
 * mode:
 *  - 'project':     all targets are inside projectRoot (in-project writes)
 *  - 'external':    targets resolved through the root-session binding but
 *                   lie outside projectRoot (DSH/profile/other-repo writes);
 *                   the gate must have top-level scope 'project+dsh'
 *  - 'targetless':  the tool has no static target (shell, schedule_*, unknown
 *                   tools); the tool is authorized by the bound project gate
 *
 * Returns a plain result object; no DSH services are used.
 */
export function evaluateProjectGate(projectRoot, targets = [], options = {}) {
  const mode =
    options && (options.mode === 'external' || options.mode === 'targetless')
      ? options.mode
      : 'project'
  const targetList = Array.isArray(targets) ? targets.filter((t) => typeof t === 'string') : []
  const missing = []
  const result = {
    allow: false,
    code: 'GATE_REQUIRED',
    summary: '',
    missing,
    targets: targetList.slice(),
    projectRoot: null,
    gatePath: null,
    gateSha256: null,
    planSha256: null,
    tier: null,
    scope: null,
    taskId: null,
  }

  const finish = () => {
    const unique = [...new Set(missing)]
    missing.length = 0
    missing.push(...unique)
    if (missing.length === 0) {
      result.allow = true
      result.code = null
      result.summary = `task gate verified (tier ${result.tier}, scope ${result.scope}${
        mode === 'external' ? ', target outside project' : ''
      })`
    } else {
      result.allow = false
      result.code = 'GATE_INVALID'
      if (missing.length === 1 && missing[0] === 'allowedRoots-target') {
        result.code = 'GATE_NOT_ALLOWED'
        result.summary = 'target is outside the gate allowedRoots'
      } else if (missing.includes('gate-file')) {
        result.code = 'GATE_REQUIRED'
        result.summary = 'task gate is missing or unreadable'
      } else if (missing.includes('gate-json')) {
        result.summary = 'task gate is not valid JSON'
      } else if (missing.includes('scope-project+dsh')) {
        result.summary = 'DSH/profile targets require a gate with top-level scope project+dsh'
      } else {
        result.summary = 'task gate is invalid or incomplete'
      }
    }
    return result
  }

  let root
  try {
    root = realpathSync(projectRoot)
    if (!statSync(root).isDirectory()) throw new Error('not a directory')
  } catch {
    missing.push('project-root')
    result.summary = 'project root is missing or not a directory'
    return result
  }
  result.projectRoot = root
  if (isExcludedProjectRoot(root)) {
    missing.push('project-root')
    result.summary = 'project root is DSH_HOME, a profile, the user home, or one of their ancestors'
    return result
  }
  if (mode === 'project' && targetList.some((target) => !within(root, target))) {
    missing.push('target-outside-project')
  }

  const gatePath = join(root, '.dsh', 'gate.json')
  result.gatePath = gatePath
  let gateBytes
  try {
    gateBytes = readFileSync(gatePath)
  } catch {
    missing.push('gate-file')
    return finish()
  }
  result.gateSha256 = sha256Hex(gateBytes)

  let gateReal
  try {
    gateReal = realpathSync(gatePath)
  } catch {
    missing.push('gate-file')
    return finish()
  }
  if (!within(root, gateReal)) {
    missing.push('gate-outside-project')
    return finish()
  }

  let gate
  try {
    gate = JSON.parse(gateBytes.toString('utf8'))
  } catch {
    missing.push('gate-json')
    return finish()
  }
  if (!isRecord(gate)) {
    missing.push('gate-json')
    return finish()
  }

  if (gate.schema !== 2) missing.push('schema')
  if (gate.status !== 'active') missing.push('status')
  if (gate.tier === 'L1' || gate.tier === 'L2') result.tier = gate.tier
  else missing.push('tier')
  if (gate.scope === 'project' || gate.scope === 'project+dsh') result.scope = gate.scope
  else missing.push('scope')
  if (mode === 'external' && gate.scope !== 'project+dsh') missing.push('scope-project+dsh')
  if (gate.projectRoot !== undefined) {
    if (
      !nonEmptyString(gate.projectRoot) ||
      !isAbsolute(gate.projectRoot) ||
      !samePath(gate.projectRoot, root)
    ) {
      missing.push('projectRoot')
    }
  }
  result.taskId = nonEmptyString(gate.taskId)
    ? gate.taskId
    : isRecord(gate.userAuthorization) && nonEmptyString(gate.userAuthorization.taskId)
      ? gate.userAuthorization.taskId
      : null

  let allowedRoots = []
  if (
    !Array.isArray(gate.allowedRoots) ||
    gate.allowedRoots.length === 0 ||
    !gate.allowedRoots.every(nonEmptyString)
  ) {
    missing.push('allowedRoots')
  } else {
    allowedRoots = gate.allowedRoots.map((value) =>
      isAbsolute(value) ? resolve(value) : resolve(root, value),
    )
  }
  if (
    mode !== 'targetless' &&
    allowedRoots.length > 0 &&
    targetList.some((target) => !allowedRoots.some((allowed) => within(allowed, target)))
  ) {
    missing.push('allowedRoots-target')
  }

  const authorization = gate.userAuthorization
  if (!isRecord(authorization)) {
    missing.push('userAuthorization')
  } else {
    if (authorization.kind !== 'execution' && authorization.kind !== 'continuation') {
      missing.push('userAuthorization.kind')
    }
    for (const field of ['quote', 'at', 'scope', 'taskId']) {
      if (!nonEmptyString(authorization[field])) missing.push(`userAuthorization.${field}`)
    }
  }

  let currentPlanHash = null
  if (!isRecord(gate.plan)) {
    missing.push('plan')
  } else {
    if (!nonEmptyString(gate.plan.path)) missing.push('plan.path')
    const declaredPlanHash = normalizeHash(gate.plan.sha256)
    if (declaredPlanHash === null) missing.push('plan.sha256')
    if (nonEmptyString(gate.plan.path)) {
      const planFile = resolveFileWithinProject(root, gate.plan.path)
      if (!planFile.ok) {
        missing.push(planFile.reason === 'outside' ? 'plan.path' : 'plan-file')
      } else {
        let bytes
        try {
          bytes = readFileSync(planFile.file)
        } catch {
          missing.push('plan-file')
        }
        if (bytes !== undefined) {
          currentPlanHash = sha256Hex(bytes)
          result.planSha256 = currentPlanHash
          if (declaredPlanHash !== null && declaredPlanHash !== currentPlanHash) {
            missing.push('plan.sha256')
          }
        }
      }
    }
  }

  const reviewerPairs = new Set()
  const reviewerAgents = new Set()
  const reviewerAngles = new Set()
  const reviewPaths = new Set()
  if (!Array.isArray(gate.planReviews) || gate.planReviews.length === 0) {
    missing.push('planReviews')
  } else {
    gate.planReviews.forEach((review, index) => {
      const tag = `review[${index}]`
      if (!isRecord(review)) {
        missing.push(tag)
        return
      }
      if (!Array.isArray(review.reviewers) || review.reviewers.length === 0) {
        missing.push(`${tag}.reviewers`)
      } else {
        for (const reviewer of review.reviewers) {
          if (
            !isRecord(reviewer) ||
            !nonEmptyString(reviewer.agent) ||
            !nonEmptyString(reviewer.angle)
          ) {
            missing.push(`${tag}.reviewers`)
          } else {
            reviewerPairs.add(
              `${reviewer.agent.trim().toLowerCase()}\u0000${reviewer.angle.trim().toLowerCase()}`,
            )
            reviewerAgents.add(reviewer.agent.trim().toLowerCase())
            reviewerAngles.add(reviewer.angle.trim().toLowerCase())
          }
        }
      }
      if (review.verdict !== 'PASS') missing.push(`${tag}.verdict`)
      const declaredReviewHash = normalizeHash(review.sha256)
      if (declaredReviewHash === null) missing.push(`${tag}.sha256`)
      const reviewedPlanHash = normalizeHash(review.reviewedPlanSha256)
      if (reviewedPlanHash === null) missing.push(`${tag}.reviewedPlanSha256`)
      else if (currentPlanHash !== null && reviewedPlanHash !== currentPlanHash) {
        missing.push(`${tag}.reviewedPlanSha256`)
      }
      if (!nonEmptyString(review.path)) {
        missing.push(`${tag}.path`)
      } else {
        reviewPaths.add(review.path.trim().toLowerCase())
        const reviewFile = resolveFileWithinProject(root, review.path)
        if (!reviewFile.ok) {
          missing.push(
            reviewFile.reason === 'invalid' || reviewFile.reason === 'outside'
              ? `${tag}.path`
              : `${tag}.file`,
          )
        } else {
          let bytes
          try {
            bytes = readFileSync(reviewFile.file)
          } catch {
            missing.push(`${tag}.file`)
          }
          if (bytes !== undefined && declaredReviewHash !== null) {
            if (sha256Hex(bytes) !== declaredReviewHash) missing.push(`${tag}.sha256`)
          }
        }
      }
    })
  }
  if (gate.tier === 'L1' && reviewerPairs.size < 1) missing.push('reviewers')
  if (gate.tier === 'L2') {
    // An entry cannot manufacture a second review by listing extra reviewers
    // inside one file: L2 requires two review entries, two reviewer identities,
    // two angles, and two distinct review paths.
    if (!Array.isArray(gate.planReviews) || gate.planReviews.length < 2) missing.push('planReviews-L2')
    if (reviewerPairs.size < 2) missing.push('reviewers-L2')
    if (reviewerAgents.size < 2) missing.push('reviewers-L2-agents')
    if (reviewerAngles.size < 2) missing.push('reviewers-L2-angles')
    if (reviewPaths.size < 2) missing.push('planReviews-L2-distinct')
  }

  if (gate.tier === 'L2') {
    if (
      !Array.isArray(gate.brainstorms) ||
      gate.brainstorms.length === 0 ||
      !gate.brainstorms.every(brainstormIsComplete)
    ) {
      missing.push('brainstorms')
    }
  }

  if (gate.tier === 'L1') {
    if (isFrameworkProject(root)) missing.push('tier-L2-framework')
    if (targetList.some((target) => isProtectedTarget(root, target))) {
      missing.push('tier-L2-protected')
    }
    // External/profile writes are configuration changes. A targetless tool
    // (shell, plugin_manager writes, schedule, unknown) cannot be bounded to
    // one low-risk path. Neither may use the single-review L1 shortcut.
    if (gate.scope === 'project+dsh' || mode === 'external') missing.push('tier-L2-external')
    if (mode === 'targetless') missing.push('tier-L2-targetless')
  }

  return finish()
}

/* --------------------------------------------------------------------------
 * Guard.
 * ------------------------------------------------------------------------ */

function rootSessionResolver(ctx, trackedAgents) {
  function findAgent(id, fromAgent) {
    if (trackedAgents.has(id)) return trackedAgents.get(id)
    const contexts = [ctx, fromAgent?.ctx]
    for (const context of contexts) {
      let agents
      try {
        agents = context?.get?.('agents')
      } catch {
        agents = undefined
      }
      if (!agents) continue
      try {
        if (typeof agents.get === 'function') {
          const agent = agents.get(id)
          if (agent) return agent
        }
      } catch {
        // Try the list fallback below.
      }
      try {
        if (typeof agents.list === 'function') {
          const list = agents.list()
          if (Array.isArray(list)) {
            const agent = list.find((entry) => entry?.id === id)
            if (agent) return agent
          }
        }
      } catch {
        // Optional lookup only; the caller falls back to the parentSession id.
      }
    }
    return undefined
  }

  return function rootSessionOf(execution) {
    const agent = execution?.agent
    if (!agent || !nonEmptyString(agent.id)) return null
    let current = agent
    const seen = new Set()
    for (;;) {
      const id = current?.id
      if (!nonEmptyString(id) || seen.has(id)) return null
      seen.add(id)
      const parentId = current?.session?.header?.parentSession
      if (!nonEmptyString(parentId)) return id
      current = findAgent(parentId, agent) ?? { id: parentId, session: { header: {} } }
    }
  }
}

function createLogRecord(execution) {
  const agent = execution?.agent
  const header = agent?.session?.header
  return {
    time: new Date().toISOString(),
    plugin: PLUGIN,
    tool: typeof execution?.name === 'string' ? execution.name : null,
    decision: 'block',
    reason: 'not evaluated',
    missing: [],
    targets: [],
    projectRoot: null,
    gatePath: null,
    planSha256: null,
    gateSha256: null,
    sessionId: typeof agent?.id === 'string' ? agent.id : null,
    rootSessionId: null,
    parentSession: typeof header?.parentSession === 'string' ? header.parentSession : null,
    build,
  }
}

function appendLog(record) {
  try {
    const file = resolveGateLogPath()
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
  } catch {
    // Best-effort: a log failure must never change or break a guard decision.
  }
}

function blockReason(tool, summary, missing, gatePath) {
  let text = `zskill-gate blocked ${tool || 'tool'}: ${summary}`
  if (Array.isArray(missing) && missing.length > 0) {
    text += ` (missing: ${missing.join(', ')})`
  }
  if (gatePath) text += `; gate: ${gatePath}`
  return `${text}. Without a valid active task gate, ordinary tools are allowed in unmanaged projects; active, corrupt or unreadable gates still fail closed.`
}

function deny(record, tool, code, summary, missing) {
  record.decision = 'block'
  record.missing = [...new Set(Array.isArray(missing) ? missing : [])]
  record.reason = blockReason(tool, summary, record.missing, record.gatePath)
  return {
    reason: record.reason,
    info: { name: PLUGIN, code: code || 'GATE_REQUIRED' },
  }
}

function allow(record, reason) {
  record.decision = 'allow'
  record.reason = reason
  record.missing = []
  return null
}

function applyEvaluation(record, tool, evaluation) {
  if (evaluation.projectRoot) record.projectRoot = evaluation.projectRoot
  if (evaluation.gatePath) record.gatePath = evaluation.gatePath
  if (evaluation.gateSha256) record.gateSha256 = evaluation.gateSha256
  if (evaluation.planSha256) record.planSha256 = evaluation.planSha256
  if (evaluation.tier) record.tier = evaluation.tier
  if (evaluation.scope) record.scope = evaluation.scope
  if (evaluation.taskId) record.taskId = evaluation.taskId
  if (evaluation.allow) return allow(record, evaluation.summary || 'task gate verified')
  return deny(
    record,
    tool,
    evaluation.code || 'GATE_INVALID',
    evaluation.summary || 'task gate is invalid or incomplete',
    evaluation.missing,
  )
}

function resolveGateBinding(record, tool) {
  if (!nonEmptyString(record.rootSessionId)) {
    return {
      denial: deny(
        record,
        tool,
        'ROOT_SESSION_UNRESOLVED',
        'cannot resolve the root session needed for the project binding',
        ['root-session'],
      ),
    }
  }
  const binding = readRootBinding(record.rootSessionId)
  if (!binding.ok && !binding.absent) {
    return {
      denial: deny(
        record,
        tool,
        binding.missing === 'binding' ? 'BINDING_MISSING' : 'BINDING_INVALID',
        binding.reason,
        [binding.missing || 'binding'],
      ),
    }
  }
  if (!binding.ok) return { bindingRoot: null }
  try {
    const real = realpathSync(binding.projectRoot)
    if (!statSync(real).isDirectory()) throw new Error('not a directory')
    if (isExcludedProjectRoot(real)) {
      return {
        denial: deny(
          record,
          tool,
          'BINDING_MISSING',
          'root-session binding points to DSH_HOME, a profile, the user home, or one of their ancestors',
          ['binding-project'],
        ),
      }
    }
    return { bindingRoot: real }
  } catch {
    return {
      denial: deny(
        record,
        tool,
        'BINDING_MISSING',
        `project root in the root-session binding is missing: ${binding.projectRoot}`,
        ['binding-project'],
      ),
    }
  }
}

function sessionGateProject(execution) {
  const cwd = sessionCwd(execution)
  if (!nonEmptyString(cwd) || !isAbsolute(cwd)) return null
  return findGateProjectFromDirectory(cwd)
}

function uniqueGateRoots(roots) {
  const result = []
  for (const root of roots) {
    if (nonEmptyString(root) && !result.some((candidate) => samePath(candidate, root))) {
      result.push(root)
    }
  }
  return result
}

function decideByGateCandidates(record, tool, roots, targets, modeForRoot) {
  const active = []
  for (const root of uniqueGateRoots(roots)) {
    const lifecycle = inspectGateLifecycle(root)
    if (lifecycle.state === 'invalid' || lifecycle.state === 'unreadable') {
      record.projectRoot = root
      record.gatePath = lifecycle.gatePath
      return deny(
        record,
        tool,
        lifecycle.state === 'unreadable' ? 'GATE_UNREADABLE' : 'GATE_INVALID',
        `task gate is ${lifecycle.state}`,
        ['gate'],
      )
    }
    if (lifecycle.state === 'active') active.push(root)
  }
  if (active.length === 0) return allow(record, 'no active task gate; tool allowed')
  for (const root of active) {
    record.projectRoot = root
    maybeBindActiveGate(record.rootSessionId, root)
    const evaluation = evaluateProjectGate(root, targets, { mode: modeForRoot(root) })
    const denial = applyEvaluation(record, tool, evaluation)
    if (denial !== null) return denial
  }
  return null
}

function decideGatedTool(execution, tool, record) {
  const bindingCheck = resolveGateBinding(record, tool)
  if (bindingCheck.denial) return bindingCheck.denial
  const bindingRoot = bindingCheck.bindingRoot ?? null

  if (TARGET_TOOLS.has(tool)) {
    const rawTargets = extractTargets(tool, execution?.arguments)
    if (rawTargets === null) {
      return deny(
        record,
        tool,
        'TARGET_UNRESOLVED',
        'target-bearing tool has no resolvable target',
        ['target'],
      )
    }
    const cwd = sessionCwd(execution)
    const resolved = []
    for (const raw of rawTargets) {
      try {
        resolved.push(resolveTargetPath(raw, cwd))
      } catch (error) {
        record.targets = [...resolved, ...rawTargets.slice(resolved.length)]
        const code = error instanceof GateError ? error.code : 'TARGET_INVALID'
        const summary =
          code === 'TARGET_SYMLINK'
            ? 'target path contains a symlink or junction component'
            : code === 'TARGET_CWD_MISSING'
              ? 'relative target has no session cwd'
              : 'target cannot be resolved'
        return deny(record, tool, code, summary, [
          code === 'TARGET_SYMLINK' ? 'target-symlink' : 'target',
        ])
      }
    }
    record.targets = uniquePaths(resolved)
    const processRoots = []
    let allProcessRecords = record.targets.length > 0
    for (const target of record.targets) {
      const container = dshContainerFor(target)
      if (!container) {
        allProcessRecords = false
        break
      }
      if (!processRoots.some((root) => samePath(root, container))) processRoots.push(container)
    }
    if (allProcessRecords && processRoots.length === 1) {
      record.projectRoot = processRoots[0]
      maybeBindActiveGate(record.rootSessionId, processRoots[0])
      return allow(record, 'process records under a real project .dsh are exempt from the task gate')
    }
    const roots = []
    for (const target of record.targets) {
      const project = findGateProject(target)
      if (project) roots.push(project)
    }
    const cwdProject = sessionGateProject(execution)
    if (cwdProject) roots.push(cwdProject)
    if (bindingRoot) roots.push(bindingRoot)
    return decideByGateCandidates(record, tool, roots, record.targets, (root) =>
      record.targets.length > 0 && record.targets.every((target) => within(root, target))
        ? 'project'
        : 'external',
    )
  }

  if (SHELL_TOOLS.has(tool)) {
    const effective = resolveShellEffectiveCwd(execution)
    if (!effective.ok) {
      return deny(record, tool, 'SHELL_WORKDIR_INVALID', effective.reason, ['workdir'])
    }
    const roots = []
    if (bindingRoot) roots.push(bindingRoot)
    const effectiveProject = findGateProjectFromDirectory(effective.cwd)
    if (effectiveProject) roots.push(effectiveProject)
    const cwdProject = sessionGateProject(execution)
    if (cwdProject) roots.push(cwdProject)
    return decideByGateCandidates(record, tool, roots, [], () => 'targetless')
  }

  const roots = []
  const cwdProject = sessionGateProject(execution)
  if (cwdProject) roots.push(cwdProject)
  if (bindingRoot) roots.push(bindingRoot)
  return decideByGateCandidates(record, tool, roots, [], () => 'targetless')
}

function makeGuard(ctx, rootSessionOf) {
  return function guard(execution) {
    const record = createLogRecord(execution)
    try {
      let rootSessionId = null
      try {
        rootSessionId = rootSessionOf(execution)
      } catch {
        rootSessionId = null
      }
      record.rootSessionId = rootSessionId

      const tool = typeof execution?.name === 'string' ? execution.name : ''
      let classification
      try {
        classification = classifyTool(tool, execution?.arguments)
      } catch {
        classification = 'gate'
      }

      if (classification === 'read') {
        allow(record, 'read-only tool allowlisted without the task gate')
        appendLog(record)
        return undefined
      }
      if (classification === 'coord') {
        allow(record, 'coordination tool allowlisted without the task gate')
        appendLog(record)
        return undefined
      }

      const denial = decideGatedTool(execution, tool, record)
      appendLog(record)
      return denial === null ? undefined : denial
    } catch (error) {
      record.decision = 'block'
      record.missing = [...new Set([...(record.missing || []), 'internal-error'])]
      record.reason = `zskill-gate blocked ${record.tool || 'tool'}: internal gate error (${errorMessage(
        error,
      )}); failing closed`
      appendLog(record)
      return {
        reason: record.reason,
        info: { name: PLUGIN, code: 'INTERNAL_ERROR' },
      }
    }
  }
}

export function apply(ctx) {
  const trackedAgents = new Map()
  appendLog({
    time: new Date().toISOString(),
    plugin: PLUGIN,
    event: 'gate-applied',
    tool: null,
    decision: 'applied',
    reason: 'zskill-gate loaded',
    missing: [],
    targets: [],
    projectRoot: null,
    gatePath: null,
    planSha256: null,
    gateSha256: null,
    sessionId: null,
    rootSessionId: null,
    parentSession: null,
    build,
  })
  if (ctx && typeof ctx.on === 'function') {
    ctx.on('agent/created', (event) => {
      const agent = event?.agent
      if (agent && nonEmptyString(agent.id)) trackedAgents.set(agent.id, agent)
    })
    ctx.on('agent/disposed', (event) => {
      const agent = event?.agent
      if (agent && nonEmptyString(agent.id)) trackedAgents.delete(agent.id)
    })
  }
  const rootSessionOf = rootSessionResolver(ctx, trackedAgents)
  const guard = makeGuard(ctx, rootSessionOf)
  ctx.effect(() => ctx.tools.guard(guard), 'zskill-gate')
}
