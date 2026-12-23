import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../failover.js'

// Generic test fixtures: no real provider, model, or account names.
const FIXTURE = {
  provider: 'test-provider',
  activeRef: 'ACTIVE_KEY',
  sourceRefs: ['SOURCE_KEY_A', 'SOURCE_KEY_B', 'SOURCE_KEY_C'],
  fallback: { provider: 'test-provider', model: 'test-model', reasoningEffort: 'high' },
}

const ENV_KEYS = [
  'ZSKILL_FAILOVER_PROVIDER',
  'ZSKILL_FAILOVER_ACTIVE_REF',
  'ZSKILL_FAILOVER_SOURCE_KEYS',
  'ZSKILL_FAILOVER_TRIGGER_CODES',
  'ZSKILL_FAILOVER_FALLBACK',
]
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
after(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

function configure(overrides = {}) {
  const config = { ...FIXTURE, ...overrides }
  process.env.ZSKILL_FAILOVER_PROVIDER = config.provider
  process.env.ZSKILL_FAILOVER_ACTIVE_REF = config.activeRef
  process.env.ZSKILL_FAILOVER_SOURCE_KEYS = config.sourceRefs.join(',')
  delete process.env.ZSKILL_FAILOVER_TRIGGER_CODES
  process.env.ZSKILL_FAILOVER_FALLBACK = JSON.stringify(config.fallback)
  return config
}

function makeHarness(options = {}) {
  const config = configure(options.config)
  const sources = options.sources ?? { A: 'value-a', B: 'value-b', C: 'value-c' }
  const active = Object.prototype.hasOwnProperty.call(options, 'active') ? options.active : 'value-a'
  const handlers = new Map()
  const values = {
    [config.activeRef]: active,
    [config.sourceRefs[0]]: sources.A,
    [config.sourceRefs[1]]: sources.B,
    [config.sourceRefs[2]]: sources.C,
  }
  const writes = []
  const logs = []
  const ctx = {
    on(event, handler) {
      handlers.set(event, handler)
      return () => {}
    },
    credentials: {
      async resolve(ref) {
        const value = values[ref]
        return value === undefined ? undefined : { value, source: 'test' }
      },
      async set(ref, value) {
        values[ref] = value
        writes.push({ ref, value })
      },
    },
    logger: {
      info(message) { logs.push(message) },
      warn(message) { logs.push(message) },
    },
  }
  apply(ctx)
  return {
    config,
    values,
    writes,
    logs,
    requestError: handlers.get('agent/request-error'),
    claimed: handlers.get('agent/inbox/claimed'),
    fallback: config.fallback,
  }
}

function makeAgent() {
  let resolveIdle
  const idle = new Promise((resolve) => { resolveIdle = resolve })
  const agent = {
    selection: undefined,
    followups: [],
    model: { select(selection) { agent.selection = selection } },
    followup(message) { agent.followups.push(message) },
    whenIdle() { return idle },
    releaseIdle() { resolveIdle() },
  }
  return agent
}

function failure(code, extra = {}) {
  return { code, ...extra }
}

async function fail(harness, agent, failureValue, next = async () => 'next') {
  return harness.requestError({
    agent,
    provider: harness.config.provider,
    failure: failureValue,
    signal: { aborted: false },
  }, next)
}

test('quota rotates A -> B -> C and retries in the same turn', async () => {
  const harness = makeHarness()
  const agent = makeAgent()
  assert.deepEqual(await fail(harness, agent, failure('QUOTA')), { kind: 'retry' })
  assert.equal(harness.values[harness.config.activeRef], 'value-b')
  assert.deepEqual(await fail(harness, agent, failure('QUOTA')), { kind: 'retry' })
  assert.equal(harness.values[harness.config.activeRef], 'value-c')
  assert.deepEqual(harness.writes.map(write => write.value), ['value-b', 'value-c'])
  assert.deepEqual(harness.logs.join('\n').match(/value-[abc]/g), null)
})

test('AUTH, status 402 and INVALID_CREDENTIAL rotate the account key', async () => {
  for (const failureValue of [
    failure('AUTH'),
    failure('OTHER_ERROR', { status: 402 }),
    failure('INVALID_CREDENTIAL'),
  ]) {
    const harness = makeHarness()
    const agent = makeAgent()
    assert.deepEqual(await fail(harness, agent, failureValue), { kind: 'retry' })
    assert.equal(harness.values[harness.config.activeRef], 'value-b')
  }
})

test('a missing active pointer starts from the first untried source key', async () => {
  const harness = makeHarness({ active: undefined })
  const agent = makeAgent()
  assert.deepEqual(await fail(harness, agent, failure('MISSING_CREDENTIAL')), { kind: 'retry' })
  assert.equal(harness.values[harness.config.activeRef], 'value-a')
  assert.deepEqual(harness.writes, [{ ref: harness.config.activeRef, value: 'value-a' }])
})

test('a legacy active pointer not in the pool rotates to the first source', async () => {
  const harness = makeHarness({ active: 'legacy-value' })
  const agent = makeAgent()
  assert.deepEqual(await fail(harness, agent, failure('QUOTA')), { kind: 'retry' })
  assert.equal(harness.values[harness.config.activeRef], 'value-a')
})

test('after all keys are tried the agent falls back and retries after idle', async () => {
  const harness = makeHarness()
  const agent = makeAgent()
  await fail(harness, agent, failure('QUOTA'))
  await fail(harness, agent, failure('QUOTA'))
  assert.deepEqual(await fail(harness, agent, failure('QUOTA')), undefined)
  assert.deepEqual(agent.selection, harness.fallback)
  assert.equal(agent.followups.length, 0)
  agent.releaseIdle()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(agent.followups.length, 1)
  assert.equal(agent.followups[0].role, 'user')
  assert.deepEqual(agent.followups[0].content, [])
  assert.equal(agent.followups[0].source.kind, 'retry')
})

test('no source keys also fall back', async () => {
  const harness = makeHarness({ sources: {} })
  const agent = makeAgent()
  assert.equal(await fail(harness, agent, failure('MISSING_CREDENTIAL')), undefined)
  assert.deepEqual(agent.selection, harness.fallback)
  agent.releaseIdle()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(agent.followups.length, 1)
})

test('a new turn resets the tried set', async () => {
  const harness = makeHarness()
  const agent = makeAgent()
  harness.claimed({ agent, turn: 1 })
  await fail(harness, agent, failure('QUOTA'))
  await fail(harness, agent, failure('QUOTA'))
  assert.equal(harness.values[harness.config.activeRef], 'value-c')
  harness.claimed({ agent, turn: 2 })
  assert.deepEqual(await fail(harness, agent, failure('QUOTA')), { kind: 'retry' })
  assert.equal(harness.values[harness.config.activeRef], 'value-a')
})

test('non-account failures delegate without rotating or falling back', async () => {
  const harness = makeHarness()
  const agent = makeAgent()
  assert.equal(await fail(harness, agent, failure('SERVER')), 'next')
  assert.equal(harness.values[harness.config.activeRef], 'value-a')
  assert.deepEqual(harness.writes, [])
  assert.equal(agent.selection, undefined)
})

test('another provider is ignored', async () => {
  const harness = makeHarness()
  const agent = makeAgent()
  const result = await harness.requestError({
    agent,
    provider: 'other-provider',
    failure: failure('QUOTA'),
    signal: { aborted: false },
  }, async () => 'next')
  assert.equal(result, 'next')
  assert.equal(harness.values[harness.config.activeRef], 'value-a')
})

test('an aborted request is not retried', async () => {
  const harness = makeHarness()
  const agent = makeAgent()
  const result = await harness.requestError({
    agent,
    provider: harness.config.provider,
    failure: failure('QUOTA'),
    signal: { aborted: true },
  }, async () => 'next')
  assert.equal(result, 'next')
  assert.equal(harness.values[harness.config.activeRef], 'value-a')
})
