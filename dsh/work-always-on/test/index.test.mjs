import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'zskill-work-index-test-'))
const originalDshHome = process.env.DSH_HOME
process.env.DSH_HOME = root

const skillDir = join(root, 'skills', 'work')
const skillFile = join(skillDir, 'SKILL.md')
mkdirSync(skillDir, { recursive: true })
const SKILL_TEXT = '# /work\n\nTEST WORKFLOW — exact bytes stay exact.\n'
writeFileSync(skillFile, SKILL_TEXT, 'utf8')
const SKILL_SHA = createHash('sha256').update(readFileSync(skillFile)).digest('hex')

const work = await import('../index.js')
const logFile = join(root, 'work-always-on', 'injections.jsonl')

after(() => {
  if (originalDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalDshHome
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  } catch {}
})

function recordsFor(sessionId) {
  try {
    return readFileSync(logFile, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((record) => record.sessionId === sessionId)
  } catch {
    return []
  }
}

async function waitFor(predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = predicate()
    if (value) return value
    if (Date.now() > deadline) {
      let log = ''
      try { log = readFileSync(logFile, 'utf8') } catch {}
      throw new Error(`timed out waiting for condition; log=${log}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function makeAgent(id, origin = 'main', cwd = root) {
  const sections = []
  const effects = []
  const systemPrompt = {
    section(definition) {
      sections.push(definition)
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        const index = sections.indexOf(definition)
        if (index >= 0) sections.splice(index, 1)
      }
    },
  }
  const agent = {
    id,
    sections,
    effects,
    session: {
      header: {
        origin,
        parentSession: origin === 'subagent' ? 'parent-session' : null,
        delegationDepth: origin === 'subagent' ? 1 : 0,
        agentPreset: 'standard',
        cwd,
      },
    },
    ctx: {
      get(name) {
        return name === 'systemPrompt' ? systemPrompt : undefined
      },
      effect(callback, label) {
        const disposer = callback()
        const entry = { label, dispose: disposer }
        effects.push(entry)
        return () => {
          if (typeof disposer === 'function') disposer()
        }
      },
      systemPrompt,
    },
  }
  return agent
}

function makeCtx({ agents = [], skillLookup, hasWorkingDirectory = false } = {}) {
  const handlers = new Map()
  const effects = []
  const logger = { info() {}, warn() {}, error() {} }
  const ctx = {
    logger,
    effects,
    lookupCalls: [],
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(handler)
      return () => {}
    },
    effect(callback, label) {
      const disposer = callback()
      effects.push({ label, dispose: disposer })
      return () => {
        if (typeof disposer === 'function') disposer()
      }
    },
    get(name) {
      if (name === 'agents') return { list: () => agents }
      if (name === 'workingDirectory' && hasWorkingDirectory) {
        return {
          defaultDirectory: root,
          host: () => ({ id: 'local-test-host', cwd: root }),
          get: () => root,
        }
      }
      return undefined
    },
    skills: {
      async get(name, options) {
        ctx.lookupCalls.push({ name, options })
        if (name !== 'work') return undefined
        return skillLookup === undefined
          ? { name: 'work', path: skillFile }
          : skillLookup(name, options)
      },
    },
    async fire(event, payload) {
      for (const handler of handlers.get(event) ?? []) await handler(payload)
    },
  }
  return ctx
}

test('apply adopts live main agents and injects the exact skill bytes', async () => {
  const agent = makeAgent(`adopt-${Date.now()}`, 'main')
  const ctx = makeCtx({ agents: [agent], hasWorkingDirectory: true })
  work.apply(ctx)
  const record = await waitFor(() => recordsFor(agent.id).find((entry) => entry.event === 'injected'))
  assert.equal(agent.sections.length, 1)
  assert.equal(agent.sections[0].name, 'zskill:work')
  assert.equal(agent.sections[0].order, 100)
  assert.equal(agent.sections[0].interpolate, false)
  assert.equal(agent.sections[0].text, SKILL_TEXT)
  assert.equal(record.sha256, SKILL_SHA)
  assert.equal(record.bytes, Buffer.byteLength(SKILL_TEXT))
  assert.equal(record.skillPath, skillFile)
  assert.equal(record.resolution, 'skills.get')
  assert.equal(record.sessionStartSource, 'plugin-load')
  assert.equal(record.build.entry.endsWith('index.js'), true)
  assert.equal(record.build.sourceSha256, createHash('sha256').update(readFileSync(record.build.entry)).digest('hex'))
  assert.equal(typeof record.build.pid, 'number')
  assert.equal(record.build.dsh === null || typeof record.build.dsh === 'string', true)
  const lookup = ctx.lookupCalls.find((entry) => entry.name === 'work')
  assert.equal(lookup.options.scope, agent)
  assert.equal(lookup.options.cwd, root)
  assert.equal(lookup.options.host, 'local-test-host')
})

test('agent/created injects a new main agent', async () => {
  const agent = makeAgent(`created-${Date.now()}`, 'main')
  const ctx = makeCtx({ agents: [] })
  work.apply(ctx)
  await ctx.fire('agent/created', { agent, source: 'new-session', signal: undefined })
  assert.equal(agent.sections.length, 1)
  const records = recordsFor(agent.id)
  assert.ok(records.some((entry) => entry.event === 'injected' && entry.sessionStartSource === 'new-session'))
})

test('subagent sessions are skipped and receive no section', async () => {
  const agent = makeAgent(`subagent-${Date.now()}`, 'subagent')
  const ctx = makeCtx({ agents: [agent] })
  work.apply(ctx)
  const record = await waitFor(() => recordsFor(agent.id).find((entry) => entry.event === 'skipped'))
  assert.equal(agent.sections.length, 0)
  assert.equal(record.reason, 'subagent-origin')
  assert.equal(record.sessionOrigin, 'subagent')
})

test('a missing skill produces a visible not-loaded error section, not an exception', async () => {
  const saved = readFileSync(skillFile)
  rmSync(skillFile)
  try {
    const agent = makeAgent(`missing-${Date.now()}`, 'main')
    const ctx = makeCtx({ agents: [] })
    work.apply(ctx)
    await ctx.fire('agent/created', { agent, source: 'new-session' })
    assert.equal(agent.sections.length, 1)
    assert.match(agent.sections[0].text, /could not be read/i)
    assert.match(agent.sections[0].text, /NOT loaded/i)
    const record = recordsFor(agent.id).find((entry) => entry.event === 'error')
    assert.equal(record.reason, 'work-skill-unreadable')
    const owned = ctx.effects.find((entry) => entry.label === 'work-always-on sections')
    assert.ok(owned)
    owned.dispose()
    assert.equal(agent.sections.length, 0, 'an error notice must be owned and removed on unload')
  } finally {
    writeFileSync(skillFile, saved)
  }
})

test('an empty skill file is an error and never registers the empty section', async () => {
  const saved = readFileSync(skillFile)
  writeFileSync(skillFile, '')
  try {
    const agent = makeAgent(`empty-${Date.now()}`, 'main')
    const ctx = makeCtx({ agents: [] })
    work.apply(ctx)
    await ctx.fire('agent/created', { agent, source: 'new-session' })
    assert.equal(agent.sections.length, 1)
    assert.match(agent.sections[0].text, /is empty/i)
    const record = recordsFor(agent.id).find((entry) => entry.event === 'error')
    assert.equal(record.reason, 'work-skill-empty')
  } finally {
    writeFileSync(skillFile, saved)
  }
})

test('the fallback file is read with its real hash when skills.get returns no path', async () => {
  const agent = makeAgent(`fallback-${Date.now()}`, 'main')
  const ctx = makeCtx({ agents: [], skillLookup: async () => ({ name: 'work' }) })
  work.apply(ctx)
  await ctx.fire('agent/created', { agent, source: 'new-session' })
  const record = await waitFor(() => recordsFor(agent.id).find((entry) => entry.event === 'injected'))
  assert.equal(record.resolution, 'fallback-file')
  assert.equal(record.sha256, SKILL_SHA)
  assert.equal(agent.sections[0].text, SKILL_TEXT)
})

test('disposing the plugin removes the sections it owns', async () => {
  const agent = makeAgent(`dispose-${Date.now()}`, 'main')
  const ctx = makeCtx({ agents: [agent] })
  work.apply(ctx)
  await waitFor(() => recordsFor(agent.id).find((entry) => entry.event === 'injected'))
  assert.equal(agent.sections.length, 1)
  const owned = ctx.effects.find((entry) => entry.label === 'work-always-on sections')
  assert.ok(owned)
  owned.dispose()
  assert.equal(agent.sections.length, 0)
})

test('unloading while skill lookup is pending leaves no section or success log behind', async () => {
  let resolveLookup
  const pending = new Promise((resolve) => { resolveLookup = resolve })
  const agent = makeAgent(`unload-pending-${Date.now()}`, 'main')
  const ctx = makeCtx({ agents: [agent], skillLookup: () => pending })
  work.apply(ctx)
  const owned = ctx.effects.find((entry) => entry.label === 'work-always-on sections')
  assert.ok(owned)
  owned.dispose()
  resolveLookup({ name: 'work', path: skillFile })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(agent.sections.length, 0)
  assert.equal(recordsFor(agent.id).filter((entry) => entry.event === 'injected').length, 0)
})

test('overlapping agent/created events for one agent activate it only once', async () => {
  const agent = makeAgent(`dedupe-${Date.now()}`, 'main')
  const ctx = makeCtx({ agents: [] })
  work.apply(ctx)
  await Promise.all([
    ctx.fire('agent/created', { agent, source: 'first' }),
    ctx.fire('agent/created', { agent, source: 'second' }),
  ])
  assert.equal(agent.sections.length, 1)
  assert.equal(recordsFor(agent.id).filter((entry) => entry.event === 'injected').length, 1)
})
