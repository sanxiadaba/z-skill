/**
 * OpenDesign quota failover.
 *
 * Stage 1 — the OpenDesign account pool backs itself up: when a request on
 * the `opendesign` route fails with a quota / credential code, the active
 * credential pointer is rotated to the next account in the pool and the
 * failed step is retried in the same turn (the retry re-resolves the
 * credential).
 *
 * Stage 2 — all accounts exhausted: point the agent at `hy4-flash` with high
 * reasoning effort, then, once the failed turn has ended, queue an empty retry
 * message so the next turn continues automatically on the fallback model.
 * The step's selection is frozen at step start, so a flat {kind:'retry'} would
 * keep calling OpenDesign; the fallback needs a fresh turn.
 *
 * The account keys live in immutable source refs; only the active pointer
 * ref is ever written. A failure part-way through cannot lose a key.
 */

import { randomUUID } from 'node:crypto'

export const name = 'zskill-failover'
export const inject = ['credentials']

const PROVIDER = 'opendesign'
/** Pointer ref used by the provider route's apiKeyEnv. */
const ACTIVE_REF = 'OPENDESIGN_API_KEY'
/** Immutable source refs holding the account keys, in rotation order. */
const SOURCE_REFS = ['OPENDESIGN_KEY_A', 'OPENDESIGN_KEY_B', 'OPENDESIGN_KEY_C']
const TRIGGER_CODES = new Set(['quota', 'account_quota', 'invalid_credential'])

/** Route the agent continues on once all OpenDesign accounts are exhausted. */
const FALLBACK = Object.freeze({
  provider: 'hy4-flash',
  model: 'hy4-flash',
  reasoningEffort: 'high',
})

function lower(value) {
  return typeof value === 'string' ? value.toLowerCase() : ''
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
    if (provider !== PROVIDER) return next()
    if (signal?.aborted) return next()
    if (!TRIGGER_CODES.has(lower(failure?.code))) return next()

    const state = stateOf(agent)

    // Stage 1: rotate to the next account not yet tried this turn.
    try {
      const [active, ...sources] = await Promise.all([
        ctx.credentials.resolve(ACTIVE_REF),
        ...SOURCE_REFS.map(ref => ctx.credentials.resolve(ref)),
      ])
      const activeValue = active?.value
      const candidates = sources
        .map(source => source?.value)
        .filter(value => typeof value === 'string' && value.length > 0)
      if (typeof activeValue !== 'string' || candidates.length === 0) return next()

      state.tried.add(activeValue)
      const current = candidates.indexOf(activeValue)
      let target
      for (let i = 1; i <= candidates.length; i += 1) {
        const candidate = candidates[(current + i + candidates.length) % candidates.length]
        if (!state.tried.has(candidate)) { target = candidate; break }
      }
      if (target !== undefined && target !== activeValue) {
        await ctx.credentials.set(ACTIVE_REF, target)
        ctx.logger?.info?.('[zskill-failover] switched account after ' + failure.code)
        return { kind: 'retry' }
      }
    } catch (error) {
      // Credential I/O is best-effort: never turn a provider failure into a
      // hard plugin error. Delegate so the normal failure path still runs.
      ctx.logger?.warn?.('[zskill-failover] switch failed: '
        + (error?.message ?? String(error)))
      return next()
    }

    // Stage 2: all accounts are exhausted → continue on hy4-flash (high).
    try {
      agent.model.select(FALLBACK)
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
      ctx.logger?.info?.('[zskill-failover] switched to hy4-flash (high) after ' + failure.code)
      return undefined
    } catch (error) {
      ctx.logger?.warn?.('[zskill-failover] fallback failed: '
        + (error?.message ?? String(error)))
      return next()
    }
  })
}
