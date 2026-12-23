/**
 * Work always-on activation layer.
 *
 * For each new main agent, reads the installed `work` skill file and registers
 * its exact bytes as a permanent system-prompt section on that agent's own
 * context. Subagent sessions (SessionHeader.origin === 'subagent') are skipped.
 * Every decision is appended to a JSONL activation log.
 *
 * The section is registered through agent.ctx, so it is scoped to one agent
 * and removed when that agent or this plugin is disposed.
 */
// Inject-only work row; the task gate is the separate zskill-gate row.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'work-always-on'
export const inject = ['skills', 'systemPrompt']

const SECTION_NAME = 'zskill:work'
const SECTION_ORDER = 100
const SKILL_NAME = 'work'
const LOG_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'work-always-on')
const LOG_FILE = join(LOG_DIR, 'injections.jsonl')
const FALLBACK_SKILL_FILE = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'skills', SKILL_NAME, 'SKILL.md')
const MODULE_PATH = fileURLToPath(import.meta.url)

function readPackageMetadata() {
  try {
    const value = JSON.parse(readFileSync(join(dirname(MODULE_PATH), 'package.json'), 'utf8'))
    return value !== null && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

function detectDshVersion() {
  const candidates = []
  if (process.env.DSH_INSTALL_DIR) candidates.push(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  if (process.resourcesPath) candidates.push(join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'))
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(readFileSync(candidate, 'utf8'))
      if (typeof value?.version === 'string') return value.version
    } catch {}
  }
  return null
}

const PACKAGE_METADATA = readPackageMetadata()
const BUILD = Object.freeze({
  package: typeof PACKAGE_METADATA.name === 'string' ? PACKAGE_METADATA.name : null,
  version: typeof PACKAGE_METADATA.version === 'string' ? PACKAGE_METADATA.version : null,
  entry: MODULE_PATH,
  sourceSha256: (() => {
    try { return createHash('sha256').update(readFileSync(MODULE_PATH)).digest('hex') } catch { return null }
  })(),
  dsh: detectDshVersion(),
  pid: process.pid,
  processStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
})
// Single source of truth: package.json name/version, no duplicated identifier.
const PLUGIN_ID = BUILD.package && BUILD.version
  ? `${BUILD.package}@${BUILD.version}`
  : (BUILD.package || 'work-always-on')

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function sessionRecord(agent, extra) {
  const header = agent.session.header
  return {
    time: new Date().toISOString(),
    plugin: PLUGIN_ID,
    sessionId: agent.id,
    sessionOrigin: header.origin ?? null,
    parentSession: header.parentSession ?? null,
    delegationDepth: header.delegationDepth ?? null,
    agentPreset: header.agentPreset ?? null,
    build: BUILD,
    ...extra,
  }
}

export function apply(ctx) {
  const owned = new Map()
  const agents = new Map()
  let disposed = false
  // Activation diagnostics only. The task gate is the separate zskill-gate row.
  const activation = new Map()

  async function activate(agent, source, signal) {
    if (disposed || signal?.aborted) return
    if (activation.has(agent.id)) return
    const header = agent.session.header
    agents.set(agent.id, agent)
    if (header.origin === 'subagent') {
      activation.set(agent.id, 'subagent')
      await log(ctx, sessionRecord(agent, {
        event: 'skipped',
        reason: 'subagent-origin',
        sessionStartSource: source,
      }))
      return
    }

    let injection
    activation.set(agent.id, 'pending')
    try {
      injection = await readWorkSkill(ctx, agent, signal)
    } catch (error) {
      if (disposed || signal?.aborted) return
      activation.set(agent.id, 'error')
      const reason = errorMessage(error)
      await log(ctx, sessionRecord(agent, {
        event: 'error',
        reason: 'work-skill-unreadable',
        error: reason,
        sessionStartSource: source,
      }))
      ctx.logger.error(`work-always-on: cannot read the installed work skill for session ${agent.id}: ${reason}`)
      // Degrade visibly: the model is told that the workflow is missing instead
      // of silently continuing as if it were active.
      ownSection(agent, `[work-always-on] The installed work skill could not be read: ${reason}. Work workflow rules are NOT loaded for this session; report this failure instead of assuming they are active.`)
      return
    }

    if (disposed || signal?.aborted) return
    const { text, hash, bytes, path, resolution } = injection
    if (bytes === 0) {
      activation.set(agent.id, 'error')
      const reason = `work skill file is empty: ${path}`
      await log(ctx, sessionRecord(agent, {
        event: 'error',
        reason: 'work-skill-empty',
        skillPath: path,
        sha256: hash,
        sessionStartSource: source,
      }))
      ctx.logger.error(`work-always-on: ${reason} (session ${agent.id})`)
      ownSection(agent, `[work-always-on] The installed work skill at ${path} is empty. Work workflow rules are NOT loaded for this session.`)
      return
    }

    ownSection(agent, text)
    activation.set(agent.id, 'injected')
    await log(ctx, sessionRecord(agent, {
      event: 'injected',
      section: SECTION_NAME,
      skillPath: path,
      sha256: hash,
      bytes,
      resolution,
      sessionStartSource: source,
    }))
    ctx.logger.info(`work-always-on: injected work skill into session ${agent.id} (sha256=${hash}, path=${path})`)
  }

  function registerSection(agent, text) {
    if (agent.ctx.get('systemPrompt') === undefined) {
      throw new Error('systemPrompt is not available on the agent context')
    }
    const dispose = agent.ctx.effect(() => agent.ctx.systemPrompt.section({
      name: SECTION_NAME,
      order: SECTION_ORDER,
      interpolate: false,
      text,
      replacement: 'The installed work workflow instructions changed.',
      retirement: 'The installed work workflow instructions are no longer injected.',
    }), 'work-always-on section')
    return dispose
  }

  // Track every registration (including error/empty notices) so unloading the
  // plugin always retires the latest section and never reveals a stale notice.
  function ownSection(agent, text) {
    const previous = owned.get(agent)
    if (previous !== undefined) {
      try { previous() } catch {}
      owned.delete(agent)
    }
    const dispose = registerSection(agent, text)
    owned.set(agent, dispose)
    return dispose
  }

  // Own every agent-scoped registration from the plugin context too, so
  // unloading/disabling this plugin removes the sections from live agents.
  ctx.effect(() => () => {
    disposed = true
    for (const dispose of owned.values()) {
      try {
        dispose()
      } catch (error) {
        ctx.logger.warn(`work-always-on: failed to dispose agent section: ${errorMessage(error)}`)
      }
    }
    owned.clear()
  }, 'work-always-on sections')

  ctx.on('agent/disposed', ({ agent }) => {
    owned.delete(agent)
    agents.delete(agent.id)
    activation.delete(agent.id)
  })

  ctx.on('agent/created', async ({ agent, source, signal }) => {
    if (disposed) return
    try {
      await activate(agent, source, signal)
    } catch (error) {
      if (disposed) return
      activation.set(agent.id, 'error')
      // Never fail agent creation because the activation layer had a problem.
      ctx.logger.error(`work-always-on: activation failed for session ${agent.id}: ${errorMessage(error)}`)
      await log(ctx, sessionRecord(agent, {
        event: 'error',
        reason: 'activation-failed',
        error: errorMessage(error),
        sessionStartSource: source,
      }))
    }
  })

  // A recomposition can replace this row while main agents already exist.
  // Adopt those live agents once so the current session does not lose work.
  function adoptLiveAgents() {
    let service
    try {
      service = ctx.get('agents')
    } catch {
      return
    }
    if (!service || typeof service.list !== 'function') return
    for (const agent of service.list()) {
      if (!agent || typeof agent.id !== 'string') continue
      if (owned.has(agent) || activation.has(agent.id)) continue
      void activate(agent, 'plugin-load', undefined).catch((error) => {
        activation.set(agent.id, 'error')
        ctx.logger.error(`work-always-on: live adoption failed for session ${agent.id}: ${errorMessage(error)}`)
      })
    }
  }

  adoptLiveAgents()
}

/**
 * Resolve the installed work skill through the agent's own skill layer first,
 * then fall back to the conventional installed path. Returns the file bytes
 * so the injected text and its SHA-256 describe the same file.
 */
async function readWorkSkill(ctx, agent, signal) {
  let lookupError
  let skill
  const workingDirectory = ctx.get('workingDirectory')
  const lookup = { scope: agent, signal }
  if (workingDirectory !== undefined) {
    const host = workingDirectory.host(agent.session)
    if (host !== undefined) {
      lookup.cwd = host.cwd
      lookup.host = host.id
    } else {
      const cwd = workingDirectory.get(agent.session) ?? workingDirectory.defaultDirectory
      if (cwd !== undefined) lookup.cwd = cwd
    }
  } else if (agent.session.header.cwd !== undefined) {
    lookup.cwd = agent.session.header.cwd
  }

  try {
    skill = await ctx.skills.get(SKILL_NAME, lookup)
  } catch (error) {
    lookupError = error
  }

  if (skill?.path !== undefined) {
    const content = await readFile(skill.path)
    return {
      text: content.toString('utf8'),
      hash: createHash('sha256').update(content).digest('hex'),
      bytes: content.length,
      path: skill.path,
      resolution: 'skills.get',
    }
  }

  try {
    const content = await readFile(FALLBACK_SKILL_FILE)
    return {
      text: content.toString('utf8'),
      hash: createHash('sha256').update(content).digest('hex'),
      bytes: content.length,
      path: FALLBACK_SKILL_FILE,
      resolution: 'fallback-file',
    }
  } catch (fallbackError) {
    const lookupPart = lookupError === undefined
      ? `skills.get(${SKILL_NAME}) returned no file path`
      : `skills.get(${SKILL_NAME}) failed: ${errorMessage(lookupError)}`
    throw new Error(`${lookupPart}; fallback ${FALLBACK_SKILL_FILE} failed: ${errorMessage(fallbackError)}`)
  }
}

async function log(ctx, record) {
  return appendLog(ctx, LOG_FILE, record)
}

async function appendLog(ctx, file, record) {
  try {
    await mkdir(LOG_DIR, { recursive: true })
    await appendFile(file, `${JSON.stringify(record)}\n`, 'utf8')
  } catch (error) {
    ctx.logger.error(`work-always-on: cannot append log ${file}: ${errorMessage(error)}`)
  }
}
