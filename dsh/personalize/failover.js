/**
 * Configuration-driven credential failover plugin.
 *
 * Stage 1 — when a request on the configured provider route fails with a
 * quota / credential code (including AUTH for an unusable key and
 * MISSING_CREDENTIAL when the active pointer is absent), the active credential
 * pointer is rotated to the next account in the configured pool and the failed
 * step is retried in the same turn (the retry re-resolves the credential). A
 * missing active pointer starts at the first untried source ref.
 *
 * Stage 2 — all accounts exhausted: point the agent at the configured fallback
 * route, then, once the failed turn has ended, queue an empty retry message so
 * the next turn continues automatically on the fallback model. The step's
 * selection is frozen at step start, so a flat {kind:'retry'} would keep calling
 * the original provider; the fallback needs a fresh turn.
 *
 * Account keys live in immutable source refs; only the active pointer ref is
 * ever written. A failure part-way through cannot lose a key. Key values are
 * never logged.
 *
 * Configuration is read when apply() runs, from these environment variables:
 *   ZSKILL_FAILOVER_PROVIDER       provider name to watch (required)
 *   ZSKILL_FAILOVER_ACTIVE_REF     credential ref of the active pointer (required)
 *   ZSKILL_FAILOVER_SOURCE_KEYS    comma-separated source refs, rotation order
 *   ZSKILL_FAILOVER_TRIGGER_CODES  optional comma-separated codes (overrides defaults)
 *   ZSKILL_FAILOVER_FALLBACK       JSON: {"provider":..,"model":..,"reasoningEffort":..}
 * With no provider/activeRef configured the plugin is a no-op.
 */

import { randomUUID } from 'node:crypto'

export const name = 'zskill-failover'
export const inject = ['credentials']

/** Generic error codes that mean "this account/key cannot be used". */
const DEFAULT_TRIGGER_CODES = [
  'quota',
  'account_quota',
  'auth',
  'invalid_credential',
  'missing_credential',
]

function list(value) {
  return typeof value === 'string'
    ? value.split(',').map((item) => item.trim()).filter(Boolean)
    : []
}

function readConfig() {
  const env = process.env
  const provider = typeof env.ZSKILL_FAILOVER_PROVIDER === 'string'
    ? env.ZSKILL_FAILOVER_PROVIDER.trim()
    : ''
  const activeRef = typeof env.ZSKILL_FAILOVER_ACTIVE_REF === 'string'
    ? env.ZSKILL_FAILOVER_ACTIVE_REF.trim()
    : ''
  const sourceRefs = list(env.ZSKILL_FAILOVER_SOURCE_KEYS)
  const configuredCodes = list(env.ZSKILL_FAILOVER_TRIGGER_CODES)
  const codes = configuredCodes.length > 0 ? configuredCodes : DEFAULT_TRIGGER_CODES

  let fallback = null
  if (typeof env.ZSKILL_FAILOVER_FALLBACK === 'string' && env.ZSKILL_FAILOVER_FALLBACK.trim()) {
    try {
      const parsed = JSON.parse(env.ZSKILL_FAILOVER_FALLBACK)
      if (parsed && typeof parsed === 'object'
        && typeof parsed.provider === 'string' && parsed.provider.length > 0
        && typeof parsed.model === 'string' && parsed.model.length > 0) {
        fallback = Object.freeze({ ...parsed })
      }
    } catch {
      // Invalid fallback config is treated as "no fallback", not a hard error.
    }
  }

  return {
    provider,
    activeRef,
    sourceRefs,
    triggerCodes: new Set(codes.map((code) => code.toLowerCase())),
    fallback,
    enabled: provider.length > 0 && activeRef.length > 0,
  }
}

function lower(value) {
  return typeof value === 'string' ? value.toLowerCase() : ''
}

/** Whether this failure is an account/key failure that should rotate the pool. */
function isAccountFailure(failure, triggerCodes) {
  if (typeof failure?.status === 'number' && failure.status === 402) return true
  return triggerCodes.has(lower(failure?.code))
}

/** Stable log label; never includes a credential value. */
function failureLabel(failure) {
  const code = typeof failure?.code === 'string' ? failure.code : 'unknown'
  return typeof failure?.status === 'number' ? `${code} status=${failure.status}` : code
}

/** Empty retry message: resumes the open task in a fresh turn. */
function retryMessage() {
  return {
    id: randomUUID(),
    role: 'user',
    content: [],
    source: { kind: 'retry' },
  }
}

export function apply(ctx) {
  const config = readConfig()

  // Per-agent failover state: the account key values already tried in the
  // current turn. Keyed by Agent so one agent's claim cannot reset another's
  // failover budget (concurrent sessions/subagents).
  const agentStates = new WeakMap()

  function stateOf(agent) {
    let state = agentStates.get(agent)
    if (state === undefined) {
      state = { turn: -1, tried: new Set() }
      agentStates.set(agent, state)
    }
    return state
  }

  // A new turn for this agent starts a fresh failover budget.
  ctx.on('agent/inbox/claimed', ({ agent, turn }) => {
    const state = stateOf(agent)
    if (state.turn !== turn) {
      state.turn = turn
      state.tried.clear()
    }
  })

  ctx.on('agent/request-error', async ({ agent, provider, failure, signal }, next) => {
    if (!config.enabled) return next()
    if (provider !== config.provider) return next()
    if (signal?.aborted) return next()
    if (!isAccountFailure(failure, config.triggerCodes)) return next()

    const state = stateOf(agent)

    // Stage 1: rotate to the next source not yet tried this turn.
    try {
      const [active, ...sources] = await Promise.all([
        ctx.credentials.resolve(config.activeRef),
        ...config.sourceRefs.map(ref => ctx.credentials.resolve(ref)),
      ])
      const activeValue = typeof active?.value === 'string' && active.value.length > 0
        ? active.value
        : undefined
      const candidates = sources
        .map(source => source?.value)
        .filter(value => typeof value === 'string' && value.length > 0)
      if (activeValue !== undefined) state.tried.add(activeValue)
      let target
      if (candidates.length > 0) {
        if (activeValue === undefined) {
          target = candidates.find(candidate => !state.tried.has(candidate))
        } else {
          const current = candidates.indexOf(activeValue)
          for (let i = 1; i <= candidates.length; i += 1) {
            const candidate = candidates[(current + i + candidates.length) % candidates.length]
            if (!state.tried.has(candidate)) { target = candidate; break }
          }
        }
      }
      if (target !== undefined && target !== activeValue) {
        await ctx.credentials.set(config.activeRef, target)
        ctx.logger?.info?.('[zskill-failover] switched account after ' + failureLabel(failure))
        return { kind: 'retry' }
      }
    } catch (error) {
      // Credential I/O is best-effort: never turn a provider failure into a
      // hard plugin error. Delegate so the normal failure path still runs.
      ctx.logger?.warn?.('[zskill-failover] switch failed: '
        + (error?.message ?? String(error)))
      return next()
    }

    // Stage 2: all accounts exhausted → continue on the configured fallback.
    if (config.fallback === null) return next()
    try {
      agent.model.select(config.fallback)
      state.tried.clear()
      const resume = () => {
        try {
          agent.followup(retryMessage())
        } catch (error) {
          ctx.logger?.warn?.('[zskill-failover] fallback follow-up failed: '
            + (error?.message ?? String(error)))
        }
      }
      // followup() during the running errored driver does not wake it; wait for
      // the driver to become idle, then queue the retry from a fresh turn.
      agent.whenIdle().then(resume, resume)
      ctx.logger?.info?.('[zskill-failover] switched to fallback '
        + config.fallback.provider + '/' + config.fallback.model
        + ' after ' + failureLabel(failure))
      return undefined
    } catch (error) {
      ctx.logger?.warn?.('[zskill-failover] fallback failed: '
        + (error?.message ?? String(error)))
      return next()
    }
  })
}
