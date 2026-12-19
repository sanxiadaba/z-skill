import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import * as gateModule from '../gate.js'

const ORIGINAL_DSH_HOME = process.env.DSH_HOME
const tempRoots = []

after(() => {
  if (ORIGINAL_DSH_HOME === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = ORIGINAL_DSH_HOME
  for (const directory of tempRoots) {
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // Best effort cleanup of test fixtures.
    }
  }
})

function normalizePath(path) {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function samePath(a, b) {
  return normalizePath(a) === normalizePath(b)
}

function newTempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'zskill-gate-test-'))
  tempRoots.push(root)
  return root
}

function setup() {
  const root = newTempRoot()
  const home = join(root, 'dsh-home')
  const project = join(root, 'project')
  mkdirSync(home, { recursive: true })
  mkdirSync(project, { recursive: true })
  process.env.DSH_HOME = home
  return { root, home, project, projectReal: realpathSync(project), homeReal: realpathSync(home) }
}

function setupWithDshHomeAt(relative) {
  const root = newTempRoot()
  const home = join(root, relative)
  const project = join(root, 'project')
  mkdirSync(home, { recursive: true })
  mkdirSync(project, { recursive: true })
  process.env.DSH_HOME = home
  return { root, home, project, projectReal: realpathSync(project), homeReal: realpathSync(home) }
}

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

function writeJson(file, value) {
  writeText(file, `${JSON.stringify(value, null, 2)}\n`)
}

function readGate(project) {
  return JSON.parse(readFileSync(join(project, '.dsh', 'gate.json'), 'utf8'))
}

function writeGate(project, gate) {
  writeJson(join(project, '.dsh', 'gate.json'), gate)
}

const BRAINSTORM = {
  decision: 'test decision',
  agents: ['agent-a'],
  angles: ['risk'],
  alternatives: ['alternative-a'],
  counterexample: 'test counterexample',
  evidence: ['evidence-a'],
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * Write a schema-2 gate plus plan and review files.  The default is a valid
 * L2 gate (two reviews with distinct agent/angle pairs, complete brainstorm,
 * execution authorization, scope project, allowedRoots [project]).
 */
function buildGate(project, options = {}) {
  const projectRoot = realpathSync(project)
  const tier = options.tier ?? 'L2'
  const planText = options.planText ?? '# plan\n'
  const planRelative = options.planPath ?? '.dsh/plan.md'
  const planFile = join(projectRoot, planRelative)
  writeText(planFile, planText)
  const planSha = options.planSha ?? sha256Text(planText)
  const reviewTexts =
    options.reviewTexts ?? (tier === 'L1' ? ['# review 1\n'] : ['# review 1\n', '# review 2\n'])
  const reviewers =
    options.reviewers ??
    (tier === 'L1'
      ? [{ agent: 'reviewer-a', angle: 'requirements' }]
      : [
          { agent: 'reviewer-a', angle: 'requirements' },
          { agent: 'reviewer-b', angle: 'technical' },
        ])
  const reviews = reviewTexts.map((text, index) => {
    const relative = `.dsh/reviews/r${index + 1}.md`
    writeText(join(projectRoot, relative), text)
    return {
      path: relative,
      sha256: sha256Text(text),
      verdict: 'PASS',
      reviewedPlanSha256: planSha,
      reviewers: [reviewers[index] ?? reviewers[reviewers.length - 1]],
    }
  })
  const gate = {
    schema: 2,
    taskId: options.taskId ?? 'task-1',
    status: options.status ?? 'active',
    projectRoot,
    tier,
    scope: options.scope ?? 'project',
    allowedRoots: (options.allowedRoots ?? [projectRoot]).map((value) => resolve(value)),
    userAuthorization: options.userAuthorization ?? {
      kind: 'execution',
      quote: 'go',
      at: '2026-01-01',
      scope: 'test task',
      taskId: options.taskId ?? 'task-1',
    },
    plan: { path: planRelative, sha256: planSha },
    planReviews: reviews,
  }
  if (options.brainstorms !== undefined) gate.brainstorms = options.brainstorms
  else if (tier === 'L2') gate.brainstorms = [clone(BRAINSTORM)]
  if (options.framework) writeText(join(projectRoot, 'skills', 'work', 'SKILL.md'), '# work\n')
  writeGate(projectRoot, gate)
  return {
    gate,
    projectRoot,
    planFile,
    planSha,
    reviewFiles: reviews.map((review) => join(projectRoot, review.path)),
    gateFile: join(projectRoot, '.dsh', 'gate.json'),
  }
}

function makeExecution(name, args, options = {}) {
  const hostCwd = options.hostCwd
  const sessionCwd = 'sessionCwd' in options ? options.sessionCwd : hostCwd
  const session = options.session === undefined ? 'root-test' : options.session
  const header = {}
  if (sessionCwd !== undefined) header.cwd = sessionCwd
  if (options.parentSession !== undefined) header.parentSession = options.parentSession
  return {
    name,
    arguments: args,
    callId: 'call-1',
    rootCallId: 'call-1',
    ...(hostCwd === undefined ? {} : { host: { cwd: hostCwd } }),
    ...(session === null ? {} : { agent: { id: session, session: { header } } }),
  }
}

function loadGuard(options = {}) {
  const labels = []
  const listeners = new Map()
  const liveAgents = new Map((options.agents ?? []).map((agent) => [agent.id, agent]))
  let guard = null
  let dispose = null
  const ctx = {
    effect(fn, label) {
      labels.push(label)
      dispose = fn()
      return dispose
    },
    tools: {
      guard(fn) {
        guard = fn
        return () => {}
      },
    },
    on(event, handler) {
      listeners.set(event, handler)
      return () => {}
    },
    get(service) {
      if (service === 'agents') {
        return {
          get: (id) => liveAgents.get(id),
          list: () => [...liveAgents.values()],
        }
      }
      return undefined
    },
    logger: { info() {}, warn() {}, error() {} },
  }
  gateModule.apply(ctx)
  assert.equal(typeof guard, 'function', 'apply must register a tools.guard function')
  assert.ok(
    labels.includes('zskill-gate'),
    'apply must register the guard through ctx.effect with the zskill-gate label',
  )
  return { guard, ctx, labels, listeners, dispose: () => dispose?.() }
}

function expectAllow(guard, execution, label) {
  const result = guard(execution)
  assert.equal(
    result,
    undefined,
    `${label ?? execution.name} should be allowed, got ${JSON.stringify(result)}`,
  )
}

function expectBlock(guard, execution, label) {
  const result = guard(execution)
  assert.notEqual(result, undefined, `${label ?? execution.name} should be blocked`)
  const reason = typeof result === 'string' ? result : result.reason
  assert.equal(typeof reason, 'string')
  assert.ok(reason.length > 0, 'a block decision must have a reason')
  return typeof result === 'string' ? { reason } : result
}

function readLogRecords(home) {
  const file = join(home, 'zskill', 'logs', 'gate.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

test('apply registers one tools guard through ctx.effect', () => {
  const loaded = loadGuard()
  assert.equal(typeof loaded.guard, 'function')
  assert.ok(loaded.labels.includes('zskill-gate'))
  assert.ok(loaded.listeners.has('agent/created'))
  assert.ok(loaded.listeners.has('agent/disposed'))
})

test('read-only and coordination tools are allowed without a gate', () => {
  const { project } = setup()
  const { guard } = loadGuard()
  const readTools = [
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
  ]
  for (const tool of readTools) {
    expectAllow(
      guard,
      makeExecution(tool, {}, { hostCwd: project, session: `root-read-${tool}` }),
      tool,
    )
  }
  for (const action of ['list_plugins', 'list_bundles', 'list_version_exemptions']) {
    expectAllow(
      guard,
      makeExecution(
        'plugin_manager',
        { action },
        { hostCwd: project, session: `root-pm-${action}` },
      ),
      `plugin_manager ${action}`,
    )
  }
  for (const tool of [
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
  ]) {
    expectAllow(
      guard,
      makeExecution(tool, {}, { hostCwd: project, session: `root-coord-${tool}` }),
      tool,
    )
  }
})

test('all other tools require a gate and block without a gate or binding', () => {
  const { project } = setup()
  const target = join(project, 'src', 'a.js')
  const { guard } = loadGuard()
  const cases = [
    ['write', { file_path: target }],
    ['write', { path: target }],
    ['write', { filePath: target }],
    ['edit', { file_path: target }],
    ['delete', { path: target }],
    ['move', { from: target, to: join(project, 'src', 'b.js') }],
    ['move', { source: target, destination: join(project, 'src', 'c.js') }],
    ['apply_patch', { input: '*** Begin Patch\n*** Add File: src/a.js\n+x\n*** End Patch\n' }],
    ['present', { files: [{ path: target }] }],
    ['plugin_manager', { action: 'install_bundle', spec: 'x' }],
    ['plugin_manager', { action: 'set_plugin', plugin: 'x', enabled: true }],
    ['plugin_manager', {}],
    ['schedule_create', { prompt: 'x' }],
    ['schedule_edit', { id: 'x' }],
    ['schedule_delete', { id: 'x' }],
    ['team_task_unknown', { id: 'x' }],
    ['team_task_create', { title: 'x' }],
    ['pwsh', { command: 'echo hi' }],
    ['bash', { command: 'echo hi' }],
    ['mystery_tool', { file_path: target }],
    ['unknown_future_tool', {}],
  ]
  for (const [index, [tool, args]] of cases.entries()) {
    expectBlock(
      guard,
      makeExecution(tool, args, { hostCwd: project, session: `root-gated-${index}` }),
      tool,
    )
  }
  expectBlock(
    guard,
    makeExecution('write', {}, { hostCwd: project, session: 'root-gated-no-target' }),
    'write without target',
  )
  expectBlock(
    guard,
    makeExecution('present', { files: [] }, { hostCwd: project, session: 'root-gated-empty' }),
    'present with empty files',
  )
  expectBlock(
    guard,
    makeExecution(
      'write',
      { file_path: 'src/no-cwd.js' },
      { sessionCwd: undefined, session: 'root-gated-no-cwd' },
    ),
    'relative target with no cwd must not use process.cwd',
  )
  expectBlock(
    guard,
    makeExecution('pwsh', { command: 'echo hi' }, { hostCwd: project, session: null }),
    'targetless tool without an agent',
  )
})

test('process records under a real project .dsh are exempt; deliverables are not', () => {
  const { project } = setup()
  const { guard } = loadGuard()
  const dshDir = join(project, '.dsh')
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(dshDir, 'state.md') }, { hostCwd: project, session: 'root-dsh-1' }),
    'write .dsh record',
  )
  expectAllow(
    guard,
    makeExecution('edit', { path: join(dshDir, 'plan.md') }, { hostCwd: project, session: 'root-dsh-1' }),
    'edit .dsh record',
  )
  expectAllow(
    guard,
    makeExecution(
      'move',
      { from: join(dshDir, 'a.md'), to: join(dshDir, 'b.md') },
      { hostCwd: project, session: 'root-dsh-1' },
    ),
    'move .dsh record',
  )
  expectAllow(
    guard,
    makeExecution('delete', { path: join(dshDir, 'old.md') }, { hostCwd: project, session: 'root-dsh-1' }),
    'delete .dsh record',
  )
  expectBlock(
    guard,
    makeExecution('write', { file_path: join(project, 'src', 'a.js') }, { hostCwd: project, session: 'root-dsh-1' }),
    'write deliverable without gate',
  )
  expectBlock(
    guard,
    makeExecution('delete', { path: dshDir }, { hostCwd: project, session: 'root-dsh-1' }),
    'the .dsh directory itself is not under .dsh/**',
  )
  expectBlock(
    guard,
    makeExecution(
      'write',
      { file_path: join(project, 'not-created', '.dsh', 'state.md') },
      { hostCwd: project, session: 'root-dsh-1' },
    ),
    '.dsh under a non-existent project root',
  )
})

test('process records stay writable while the gate is invalid', () => {
  const { project } = setup()
  buildGate(project)
  const gate = readGate(project)
  gate.planReviews[0].reviewedPlanSha256 = '0'.repeat(64)
  writeGate(project, gate)
  const { guard } = loadGuard()
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(project, '.dsh', 'state.md') }, { hostCwd: project, session: 'root-stale-dsh' }),
    '.dsh record with invalid gate',
  )
  expectBlock(
    guard,
    makeExecution('write', { file_path: join(project, 'src', 'a.js') }, { hostCwd: project, session: 'root-stale-dsh' }),
    'deliverable with invalid gate',
  )
})

test('DSH_HOME, profiles and other .dsh locations are not exempt', () => {
  let context = setupWithDshHomeAt('.dsh')
  let { guard } = loadGuard()
  for (const target of [
    join(context.home, 'sessions', 's.jsonl'),
    join(context.home, 'profiles', 'desktop', 'settings.json'),
    join(context.home, 'profiles', 'desktop', '.dsh', 'state.md'),
    join(context.home, 'zskill', 'logs', 'gate.jsonl'),
  ]) {
    expectBlock(
      guard,
      makeExecution('write', { file_path: target }, { hostCwd: context.root, session: 'root-home-1' }),
      target,
    )
  }

  context = setup()
  guard = loadGuard().guard
  for (const target of [
    join(context.home, 'profiles', 'desktop', 'settings.json'),
    join(context.home, '.dsh', 'state.md'),
    join(context.root, '.dsh', 'state.md'),
  ]) {
    expectBlock(
      guard,
      makeExecution('write', { file_path: target }, { hostCwd: context.root, session: 'root-home-2' }),
      target,
    )
  }
})

test('mixed .dsh and deliverable targets are rejected overall, even with a valid gate', () => {
  const { project } = setup()
  buildGate(project)
  const { guard } = loadGuard()
  const patch = [
    '*** Begin Patch',
    `*** Update File: ${join(project, '.dsh', 'state.md')}`,
    '@@',
    `*** Update File: ${join(project, 'src', 'a.js')}`,
    '@@',
    '*** End Patch',
  ].join('\n')
  const mixed = expectBlock(
    guard,
    makeExecution('apply_patch', { input: patch }, { hostCwd: project, session: 'root-mixed-1' }),
    'mixed apply_patch',
  )
  assert.match(mixed.reason, /mixed/i)
  expectBlock(
    guard,
    makeExecution(
      'move',
      { from: join(project, '.dsh', 'a.md'), to: join(project, 'src', 'a.js') },
      { hostCwd: project, session: 'root-mixed-2' },
    ),
    'mixed move',
  )
  expectBlock(
    guard,
    makeExecution(
      'present',
      {
        files: [
          { path: join(project, '.dsh', 'a.md') },
          { path: join(project, 'src', 'a.js') },
        ],
      },
      { hostCwd: project, session: 'root-mixed-3' },
    ),
    'mixed present',
  )
})

test('apply_patch parser extracts add, update, delete and move targets', () => {
  const patch = [
    '*** Begin Patch',
    '*** Add File: a/one.js',
    '+x',
    '*** Update File: b/two.js',
    '@@',
    '*** Move to: c/three.js',
    '*** Delete File: d/four.js',
    '*** End Patch',
  ].join('\r\n')
  assert.deepEqual(gateModule.parseApplyPatchTargets(patch), [
    'a/one.js',
    'b/two.js',
    'c/three.js',
    'd/four.js',
  ])
  assert.deepEqual(gateModule.parseApplyPatchTargets('*** Begin Patch\n*** End Patch\n'), [])
  assert.deepEqual(
    gateModule.parseApplyPatchTargets('*** Add File: a\n+*** Add File: not-a-marker\n*** End Patch'),
    ['a'],
  )
  assert.equal(
    gateModule.extractTargets('apply_patch', {
      input: '*** Begin Patch\n*** Add File:   \n*** End Patch\n',
    }),
    null,
  )
  assert.deepEqual(
    gateModule.parseApplyPatchTargets('*** Add File: a\n*** Add File:   \n*** End Patch'),
    [],
  )
})

test('apply_patch targets are resolved per cwd; cross-project patches are rejected', () => {
  let context = setup()
  let { guard } = loadGuard()
  const allDshPatch = [
    '*** Begin Patch',
    `*** Add File: ${join(context.project, '.dsh', 'new.md')}`,
    '+x',
    `*** Update File: ${join(context.project, '.dsh', 'state.md')}`,
    '@@',
    `*** Move to: ${join(context.project, '.dsh', 'moved.md')}`,
    `*** Delete File: ${join(context.project, '.dsh', 'old.md')}`,
    '*** End Patch',
  ].join('\n')
  expectAllow(
    guard,
    makeExecution('apply_patch', { input: allDshPatch }, { hostCwd: context.project, session: 'root-ap-1' }),
    'all-.dsh apply_patch',
  )
  expectAllow(
    guard,
    makeExecution(
      'apply_patch',
      { input: '*** Begin Patch\n*** Add File: .dsh/rel.md\n+x\n*** End Patch\n' },
      { hostCwd: context.project, session: 'root-ap-2' },
    ),
    'relative all-.dsh apply_patch',
  )
  expectBlock(
    guard,
    makeExecution(
      'apply_patch',
      {
        input: `*** Begin Patch\n*** Add File: ${join(context.project, 'src', 'a.js')}\n+x\n*** End Patch\n`,
      },
      { hostCwd: context.project, session: 'root-ap-3' },
    ),
    'deliverable apply_patch without gate',
  )
  expectBlock(
    guard,
    makeExecution(
      'apply_patch',
      { input: '*** Begin Patch\n*** End Patch\n' },
      { hostCwd: context.project, session: 'root-ap-4' },
    ),
    'apply_patch with no targets',
  )

  context = setup()
  const otherProject = join(context.root, 'project2')
  mkdirSync(otherProject)
  buildGate(context.project)
  buildGate(otherProject)
  guard = loadGuard().guard
  const crossPatch = [
    '*** Begin Patch',
    `*** Update File: ${join(context.project, 'src', 'a.js')}`,
    '@@',
    `*** Update File: ${join(otherProject, 'src', 'b.js')}`,
    '@@',
    '*** End Patch',
  ].join('\n')
  const cross = expectBlock(
    guard,
    makeExecution('apply_patch', { input: crossPatch }, { hostCwd: context.project, session: 'root-ap-5' }),
    'cross-project apply_patch',
  )
  assert.match(cross.reason, /cross-project|multiple projects/i)
  expectBlock(
    guard,
    makeExecution(
      'move',
      { from: join(context.project, 'src', 'a.js'), to: join(otherProject, 'src', 'b.js') },
      { hostCwd: context.project, session: 'root-ap-6' },
    ),
    'cross-project move',
  )
})

test('relative targets use the session cwd; absolute targets find their own project gate', () => {
  const { root, project } = setup()
  buildGate(project)
  const other = join(root, 'other-cwd')
  mkdirSync(other)
  buildGate(other)
  const framework = join(root, 'z_framework')
  mkdirSync(framework)
  const zskill = join(root, 'z-skill')
  mkdirSync(zskill)
  buildGate(zskill)
  const originalCwd = process.cwd()
  try {
    process.chdir(other)
    const { guard } = loadGuard()

    expectAllow(
      guard,
      makeExecution(
        'write',
        { file_path: 'src/rel.txt' },
        { hostCwd: project, sessionCwd: framework, session: 'root-cwd-1' },
      ),
      'relative target with host cwd',
    )
    let records = readLogRecords(process.env.DSH_HOME)
    const relativeRecord = records.find(
      (record) => record.tool === 'write' && record.sessionId === 'root-cwd-1',
    )
    assert.ok(relativeRecord)
    assert.ok(
      samePath(relativeRecord.projectRoot, project),
      'relative target must use execution.host.cwd, not process.cwd or the session header cwd',
    )

    expectAllow(
      guard,
      makeExecution(
        'write',
        { file_path: 'src/fallback.txt' },
        { sessionCwd: project, session: 'root-cwd-2' },
      ),
      'relative target with session header cwd fallback',
    )

    expectBlock(
      guard,
      makeExecution(
        'write',
        { file_path: 'src/no-cwd.txt' },
        { sessionCwd: undefined, session: 'root-cwd-3' },
      ),
      'relative target with no cwd must not use process.cwd (which has a valid gate here)',
    )

    expectAllow(
      guard,
      makeExecution(
        'write',
        { file_path: join(zskill, 'src', 'abs.txt') },
        { hostCwd: framework, sessionCwd: framework, session: 'root-cwd-4' },
      ),
      'absolute target in another project while cwd is z_framework',
    )
    records = readLogRecords(process.env.DSH_HOME)
    const absoluteRecord = records.find(
      (record) => record.tool === 'write' && record.sessionId === 'root-cwd-4',
    )
    assert.ok(absoluteRecord)
    assert.ok(samePath(absoluteRecord.projectRoot, zskill))
  } finally {
    process.chdir(originalCwd)
  }
})

test('a valid schema 2 L2 gate with two reviews allows in-project writes', () => {
  const { project, home } = setup()
  const info = buildGate(project)
  const { guard } = loadGuard()
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(project, 'src', 'a.js') }, { hostCwd: project, session: 'root-valid-l2' }),
    'valid L2 gate',
  )
  const record = readLogRecords(home).at(-1)
  assert.equal(record.decision, 'allow')
  assert.ok(samePath(record.projectRoot, info.projectRoot))
  assert.equal(record.planSha256, info.planSha)
  assert.equal(record.gateSha256, sha256File(info.gateFile))
})

test('uppercase SHA-256 hex values (as used by the live gate) are accepted', () => {
  const { project } = setup()
  buildGate(project)
  const gate = readGate(project)
  gate.plan.sha256 = gate.plan.sha256.toUpperCase()
  for (const review of gate.planReviews) {
    review.sha256 = review.sha256.toUpperCase()
    review.reviewedPlanSha256 = review.reviewedPlanSha256.toUpperCase()
  }
  writeGate(project, gate)
  const { guard } = loadGuard()
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(project, 'src', 'upper.js') }, { hostCwd: project, session: 'root-upper' }),
    'uppercase hashes',
  )
})

test('a valid L1 gate with one review allows a non-framework, non-protected target', () => {
  const first = setup()
  buildGate(first.project, { tier: 'L1' })
  const { guard } = loadGuard()
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(first.project, 'src', 'l1.js') }, { hostCwd: first.project, session: 'root-l1' }),
    'L1 single review',
  )

  const second = setup()
  buildGate(second.project, {
    tier: 'L1',
    userAuthorization: {
      kind: 'continuation',
      quote: 'continue',
      at: '2026-01-02',
      scope: 'test task',
      taskId: 'task-1',
    },
  })
  const { guard: guard2 } = loadGuard()
  expectAllow(
    guard2,
    makeExecution('write', { file_path: join(second.project, 'src', 'l1b.js') }, { hostCwd: second.project, session: 'root-l1b' }),
    'L1 continuation authorization',
  )
})

test('L1 is rejected for framework projects and protected paths', () => {
  const frameworkContext = setup()
  buildGate(frameworkContext.project, { tier: 'L1', framework: true })
  const { guard: frameworkGuard } = loadGuard()
  const frameworkResult = expectBlock(
    frameworkGuard,
    makeExecution('write', { file_path: join(frameworkContext.project, 'src', 'a.js') }, { hostCwd: frameworkContext.project, session: 'root-l1-framework' }),
    'L1 in a framework project',
  )
  assert.match(frameworkResult.reason, /tier-L2-framework/)

  const protectedContext = setup()
  buildGate(protectedContext.project, { tier: 'L1' })
  const { guard } = loadGuard()
  const protectedTargets = [
    'skills/work/SKILL.md',
    'rules/AGENTS.md',
    'evolution/LEDGER.md',
    'dsh/work-always-on/gate.js',
    '.github/workflows/ci.yml',
    'templates/state.md',
    'README.md',
    'package.json',
    'cordis.patch.yml',
  ]
  for (const [index, relative] of protectedTargets.entries()) {
    const result = expectBlock(
      guard,
      makeExecution('write', { file_path: join(protectedContext.project, relative) }, { hostCwd: protectedContext.project, session: `root-l1-protected-${index}` }),
      relative,
    )
    assert.match(result.reason, /tier-L2-protected/)
  }
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(protectedContext.project, 'src', 'README.md') }, { hostCwd: protectedContext.project, session: 'root-l1-nested' }),
    'nested README.md is not a protected root file',
  )
})

test('L1 cannot authorize external/profile writes or targetless tools', () => {
  const context = setup()
  const profileDir = join(context.home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })

  // A valid L2 gate first creates the binding for this root session; then the
  // same project declares L1 and tries to reuse that binding for profile/targetless.
  buildGate(context.project, {
    tier: 'L2',
    scope: 'project+dsh',
    allowedRoots: [context.project, profileDir],
  })
  const { guard } = loadGuard()
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(context.project, 'src', 'a.js') }, { hostCwd: context.project, session: 'root-l1-ext' }),
    'valid L2 in-project write creates the binding',
  )

  buildGate(context.project, {
    tier: 'L1',
    scope: 'project+dsh',
    allowedRoots: [context.project, profileDir],
  })
  const external = expectBlock(
    guard,
    makeExecution('write', { file_path: join(profileDir, 'cordis.patch.yml') }, { hostCwd: context.root, session: 'root-l1-ext' }),
    'L1 external profile write',
  )
  assert.match(external.reason, /tier-L2-external/)
  const targetlessWithScope = expectBlock(
    guard,
    makeExecution('pwsh', { command: 'echo hi' }, { hostCwd: context.project, session: 'root-l1-ext' }),
    'L1 targetless shell with project+dsh scope',
  )
  assert.match(targetlessWithScope.reason, /tier-L2-targetless/)

  const plain = setup()
  buildGate(plain.project, { tier: 'L1', scope: 'project', allowedRoots: [plain.project] })
  const loaded = loadGuard()
  expectAllow(
    loaded.guard,
    makeExecution('write', { file_path: join(plain.project, 'src', 'a.js') }, { hostCwd: plain.project, session: 'root-l1-targetless' }),
    'L1 in-project write is still allowed',
  )
  const targetless = expectBlock(
    loaded.guard,
    makeExecution('pwsh', { command: 'echo hi' }, { hostCwd: plain.project, session: 'root-l1-targetless' }),
    'L1 targetless shell in a plain project',
  )
  assert.match(targetless.reason, /tier-L2-targetless/)
})

test('L2 requires two distinct review entries, reviewer identities, angles and paths', () => {
  const scenarios = [
    ['one review entry listing two reviewers', (gate) => {
      gate.planReviews = [{
        ...gate.planReviews[0],
        reviewers: [
          { agent: 'reviewer-a', angle: 'requirements' },
          { agent: 'reviewer-b', angle: 'technical' },
        ],
      }]
    }, /planReviews-L2/],
    ['two entries sharing one agent with different angles', (gate) => {
      gate.planReviews[1].reviewers = [{ agent: 'reviewer-a', angle: 'technical' }]
    }, /reviewers-L2-agents/],
    ['two entries with different agents sharing one angle', (gate) => {
      gate.planReviews[1].reviewers = [{ agent: 'reviewer-b', angle: 'requirements' }]
    }, /reviewers-L2-angles/],
    ['two entries pointing at the same review file', (gate) => {
      gate.planReviews[1].path = gate.planReviews[0].path
      gate.planReviews[1].sha256 = gate.planReviews[0].sha256
      gate.planReviews[1].reviewers = [{ agent: 'reviewer-b', angle: 'technical' }]
    }, /planReviews-L2-distinct/],
    ['two entries with the same agent and angle', (gate) => {
      gate.planReviews[1].reviewers = [{ agent: 'reviewer-a', angle: 'requirements' }]
    }, /reviewers-L2/],
  ]
  for (const [index, [name, mutate, expected]] of scenarios.entries()) {
    const { project } = setup()
    buildGate(project)
    const gate = readGate(project)
    mutate(gate)
    writeGate(project, gate)
    const { guard } = loadGuard()
    const result = expectBlock(
      guard,
      makeExecution('write', { file_path: join(project, 'src', 'a.js') }, { hostCwd: project, session: `root-l2-distinct-${index}` }),
      name,
    )
    assert.match(result.reason, expected, name)
  }
})

test('stale hashes, non-PASS verdicts, missing reviews, invalid authorization and incomplete L2 data block', () => {
  const scenarios = [
    ['stale reviewedPlanSha256', (project) => {
      const gate = readGate(project)
      gate.planReviews[0].reviewedPlanSha256 = '0'.repeat(64)
      writeGate(project, gate)
    }],
    ['plan changed after gate write', (project, info) => {
      writeText(info.planFile, '# changed plan\n')
    }],
    ['review file changed after gate write', (project, info) => {
      writeText(info.reviewFiles[0], '# changed review\n')
    }],
    ['review.sha256 wrong', (project) => {
      const gate = readGate(project)
      gate.planReviews[0].sha256 = '0'.repeat(64)
      writeGate(project, gate)
    }],
    ['verdict is not PASS', (project) => {
      const gate = readGate(project)
      gate.planReviews[0].verdict = 'FAIL'
      writeGate(project, gate)
    }],
    ['no plan reviews', (project) => {
      const gate = readGate(project)
      gate.planReviews = []
      writeGate(project, gate)
    }],
    ['L2 with a single review', (project) => {
      const gate = readGate(project)
      gate.planReviews = [gate.planReviews[0]]
      writeGate(project, gate)
    }],
    ['L2 with the same reviewer pair twice', (project) => {
      const gate = readGate(project)
      gate.planReviews[1].reviewers = [gate.planReviews[0].reviewers[0]]
      writeGate(project, gate)
    }],
    ['one review has empty reviewers', (project) => {
      const gate = readGate(project)
      gate.planReviews[1].reviewers = []
      writeGate(project, gate)
    }],
    ['status draft', (project) => {
      const gate = readGate(project)
      gate.status = 'draft'
      writeGate(project, gate)
    }],
    ['status done', (project) => {
      const gate = readGate(project)
      gate.status = 'done'
      writeGate(project, gate)
    }],
    ['schema 1', (project) => {
      const gate = readGate(project)
      gate.schema = 1
      writeGate(project, gate)
    }],
    ['projectRoot mismatch', (project) => {
      const gate = readGate(project)
      gate.projectRoot = join(project, 'elsewhere')
      writeGate(project, gate)
    }],
    ['authorization (old field name) is not accepted', (project) => {
      const gate = readGate(project)
      gate.authorization = gate.userAuthorization
      delete gate.userAuthorization
      writeGate(project, gate)
    }],
    ['userAuthorization.kind invalid', (project) => {
      const gate = readGate(project)
      gate.userAuthorization.kind = 'approved'
      writeGate(project, gate)
    }],
    ['userAuthorization.quote missing', (project) => {
      const gate = readGate(project)
      gate.userAuthorization.quote = ''
      writeGate(project, gate)
    }],
    ['scope invalid', (project) => {
      const gate = readGate(project)
      gate.scope = 'everything'
      writeGate(project, gate)
    }],
    ['allowedRoots invalid', (project) => {
      const gate = readGate(project)
      gate.allowedRoots = []
      writeGate(project, gate)
    }],
    ['target outside allowedRoots', (project) => {
      const gate = readGate(project)
      gate.allowedRoots = [join(project, 'docs')]
      writeGate(project, gate)
    }],
    ['plan path outside project', (project) => {
      const outside = join(dirname(project), 'outside-plan.md')
      const text = '# outside plan\n'
      writeText(outside, text)
      const gate = readGate(project)
      gate.plan = { path: outside, sha256: sha256Text(text) }
      writeGate(project, gate)
    }],
    ['review path outside project', (project) => {
      const outside = join(dirname(project), 'outside-review.md')
      const text = '# outside review\n'
      writeText(outside, text)
      const gate = readGate(project)
      gate.planReviews[0].path = outside
      gate.planReviews[0].sha256 = sha256Text(text)
      writeGate(project, gate)
    }],
    ['L2 brainstorms empty', (project) => {
      const gate = readGate(project)
      gate.brainstorms = []
      writeGate(project, gate)
    }],
    ['L2 brainstorm evidence empty', (project) => {
      const gate = readGate(project)
      gate.brainstorms[0].evidence = []
      writeGate(project, gate)
    }],
    ['L2 brainstorm counterexample missing', (project) => {
      const gate = readGate(project)
      delete gate.brainstorms[0].counterexample
      writeGate(project, gate)
    }],
  ]

  for (const [index, [name, mutate]] of scenarios.entries()) {
    const { project } = setup()
    const info = buildGate(project)
    mutate(project, info)
    const { guard } = loadGuard()
    const result = expectBlock(
      guard,
      makeExecution(
        'write',
        { file_path: join(project, 'src', 'a.js') },
        { hostCwd: project, session: `root-scenario-${index}` },
      ),
      name,
    )
    assert.equal(result.info?.name, 'zskill-gate', name)
  }
})

test('an active in-project gate creates the root binding; children inherit it; targetless tools use it', () => {
  const { root, home, project } = setup()
  const profileDir = join(home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  buildGate(project, { scope: 'project+dsh', allowedRoots: [project, profileDir] })
  const { guard } = loadGuard({
    agents: [
      { id: 'root-bind-multi', session: { header: {} } },
      {
        id: 'mid-bind-multi',
        session: { header: { parentSession: 'root-bind-multi' } },
      },
    ],
  })

  expectAllow(
    guard,
    makeExecution('write', { file_path: join(project, 'src', 'a.js') }, { hostCwd: project, session: 'root-bind-1' }),
    'in-project write in root session',
  )
  const bindingFile = join(home, 'zskill', 'session-bindings', 'root-bind-1.json')
  assert.ok(existsSync(bindingFile), 'the gate must create the root-session binding')
  const binding = JSON.parse(readFileSync(bindingFile, 'utf8'))
  assert.ok(samePath(binding.projectRoot, realpathSync(project)))
  assert.equal(binding.rootSessionId, 'root-bind-1')
  assert.equal(typeof binding.at, 'string')
  assert.equal(binding.source, 'zskill-gate')

  expectAllow(
    guard,
    makeExecution(
      'write',
      { file_path: join(profileDir, 'settings.json') },
      { hostCwd: root, session: 'child-bind-1', parentSession: 'root-bind-1' },
    ),
    'child agent inherits the root binding for a DSH target',
  )

  expectAllow(
    guard,
    makeExecution('pwsh', { command: 'echo hi' }, { hostCwd: root, session: 'root-bind-1' }),
    'targetless shell in the bound root session',
  )
  expectAllow(
    guard,
    makeExecution(
      'pwsh',
      { command: 'echo hi' },
      { hostCwd: root, session: 'child-bind-1', parentSession: 'root-bind-1' },
    ),
    'targetless shell in a child session',
  )
  expectBlock(
    guard,
    makeExecution('pwsh', { command: 'echo hi' }, { hostCwd: project, session: 'root-unbound-shell' }),
    'targetless shell without a binding does not use cwd as a fallback',
  )

  expectAllow(
    guard,
    makeExecution('write', { file_path: join(project, 'src', 'multi.js') }, { hostCwd: project, session: 'root-bind-multi' }),
    'in-project write in the multi-level root session',
  )
  assert.ok(existsSync(join(home, 'zskill', 'session-bindings', 'root-bind-multi.json')))
  expectAllow(
    guard,
    makeExecution(
      'write',
      { file_path: join(profileDir, 'multi.txt') },
      { hostCwd: project, session: 'leaf-bind-multi', parentSession: 'mid-bind-multi' },
    ),
    'grandchild inherits the root binding through the parent chain',
  )
})

test('agent/created and agent/disposed events feed the root-session chain', () => {
  const { home, project } = setup()
  const profileDir = join(home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  buildGate(project, { scope: 'project+dsh', allowedRoots: [project, profileDir] })
  const loaded = loadGuard()
  const created = loaded.listeners.get('agent/created')
  const disposed = loaded.listeners.get('agent/disposed')
  assert.equal(typeof created, 'function')
  assert.equal(typeof disposed, 'function')

  created({ agent: { id: 'event-root', session: { header: {} } } })
  created({
    agent: { id: 'event-mid', session: { header: { parentSession: 'event-root' } } },
  })
  expectAllow(
    loaded.guard,
    makeExecution(
      'write',
      { file_path: join(project, 'src', 'event.js') },
      { hostCwd: project, session: 'event-root' },
    ),
    'event tracked root write',
  )
  expectAllow(
    loaded.guard,
    makeExecution(
      'write',
      { file_path: join(profileDir, 'event.txt') },
      { hostCwd: project, session: 'event-leaf', parentSession: 'event-mid' },
    ),
    'event tracked grandchild write',
  )
  disposed({ agent: { id: 'event-mid' } })
  expectBlock(
    loaded.guard,
    makeExecution(
      'write',
      { file_path: join(profileDir, 'event2.txt') },
      { hostCwd: project, session: 'event-leaf', parentSession: 'event-mid' },
    ),
    'grandchild after its intermediate agent is disposed',
  )
})

test('a DSH_HOME whose own directory is named .dsh still allows bound, allowed profile targets', () => {
  const context = setupWithDshHomeAt('.dsh')
  const profileDir = join(context.home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  buildGate(context.project, {
    scope: 'project+dsh',
    allowedRoots: [context.project, profileDir],
  })
  const { guard } = loadGuard()
  expectAllow(
    guard,
    makeExecution(
      'write',
      { file_path: join(context.project, 'src', 'a.js') },
      { hostCwd: context.project, session: 'root-dotdsh-1' },
    ),
    'in-project write creates the binding',
  )
  expectAllow(
    guard,
    makeExecution(
      'write',
      { file_path: join(profileDir, 'settings.json') },
      { hostCwd: context.root, session: 'root-dotdsh-1' },
    ),
    'profile target under a .dsh-named DSH_HOME with a binding',
  )
  expectAllow(
    guard,
    makeExecution(
      'write',
      { file_path: join(profileDir, 'child.json') },
      { hostCwd: context.root, session: 'child-dotdsh-1', parentSession: 'root-dotdsh-1' },
    ),
    'child profile target under a .dsh-named DSH_HOME',
  )
})

test('DSH/profile targets require scope project+dsh and a root-session binding', () => {
  let context = setup()
  let profileDir = join(context.home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  buildGate(context.project, { scope: 'project', allowedRoots: [context.project, profileDir] })
  let { guard } = loadGuard()
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(context.project, 'src', 'a.js') }, { hostCwd: context.project, session: 'root-scope-1' }),
    'in-project write creates the binding',
  )
  let result = expectBlock(
    guard,
    makeExecution('write', { file_path: join(profileDir, 'settings.json') }, { hostCwd: context.root, session: 'root-scope-1' }),
    'profile target with scope project',
  )
  assert.match(result.reason, /scope-project\+dsh/)

  context = setup()
  profileDir = join(context.home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  buildGate(context.project, { scope: 'project+dsh', allowedRoots: [context.project, profileDir] })
  guard = loadGuard().guard
  result = expectBlock(
    guard,
    makeExecution('write', { file_path: join(profileDir, 'settings.json') }, { hostCwd: context.root, session: 'root-scope-missing' }),
    'profile target without a binding',
  )
  assert.match(result.reason, /binding/i)

  context = setup()
  profileDir = join(context.home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  const notAllowed = join(context.root, 'not-allowed')
  mkdirSync(notAllowed)
  buildGate(context.project, { scope: 'project+dsh', allowedRoots: [context.project, profileDir] })
  guard = loadGuard().guard
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(context.project, 'src', 'a.js') }, { hostCwd: context.project, session: 'root-scope-2' }),
    'in-project write creates the binding for the allowedRoots check',
  )
  result = expectBlock(
    guard,
    makeExecution('write', { file_path: join(notAllowed, 'x.txt') }, { hostCwd: context.root, session: 'root-scope-2' }),
    'profile-like target outside allowedRoots',
  )
  assert.match(result.reason, /allowedRoots/)
})

test('binding parse failures, multiple candidates and invalid targets fail closed', () => {
  const { root, home, project } = setup()
  const profileDir = join(home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  const otherProject = join(root, 'other-project')
  mkdirSync(otherProject)
  buildGate(project, { scope: 'project+dsh', allowedRoots: [project, profileDir] })
  const { guard } = loadGuard()
  const bindingsDir = join(home, 'zskill', 'session-bindings')
  mkdirSync(bindingsDir, { recursive: true })
  const cases = [
    ['multiple candidates', { projectRoot: project, candidates: [otherProject] }, /binding/i],
    ['not JSON', '{not json', /binding/i],
    ['no projectRoot', { at: 'now' }, /binding/i],
    ['relative projectRoot', { projectRoot: 'relative/project' }, /binding/i],
    ['excluded projectRoot', { projectRoot: home }, /binding/i],
    ['projectRoot without a gate', { projectRoot: otherProject }, /task gate|gate-file|missing/i],
  ]
  for (const [index, [name, content, expected]] of cases.entries()) {
    const sessionId = `root-binding-${index}`
    writeText(
      join(bindingsDir, `${sessionId}.json`),
      typeof content === 'string' ? content : `${JSON.stringify(content)}\n`,
    )
    const result = expectBlock(
      guard,
      makeExecution('write', { file_path: join(profileDir, 'settings.json') }, { hostCwd: root, session: sessionId }),
      name,
    )
    assert.match(result.reason, expected, name)
  }

  const invalidProject = join(root, 'invalid-project')
  mkdirSync(invalidProject)
  buildGate(invalidProject)
  const invalidGate = readGate(invalidProject)
  invalidGate.status = 'draft'
  writeGate(invalidProject, invalidGate)
  const sessionId = 'root-binding-stale'
  writeText(
    join(bindingsDir, `${sessionId}.json`),
    `${JSON.stringify({ projectRoot: invalidProject })}\n`,
  )
  const stale = expectBlock(
    guard,
    makeExecution('write', { file_path: join(profileDir, 'settings.json') }, { hostCwd: root, session: sessionId }),
    'binding to a project with an inactive gate',
  )
  assert.match(stale.reason, /status|invalid/i)
})

test('present resolves files[].path and fails closed without targets', () => {
  const { project } = setup()
  buildGate(project)
  const { guard } = loadGuard()
  expectAllow(
    guard,
    makeExecution('present', { files: [{ path: join(project, 'src', 'a.png') }] }, { hostCwd: project, session: 'root-present-1' }),
    'present with a gated target',
  )
  expectBlock(
    guard,
    makeExecution('present', { files: [] }, { hostCwd: project, session: 'root-present-2' }),
    'present with no files',
  )
  expectBlock(
    guard,
    makeExecution('present', { files: [{}] }, { hostCwd: project, session: 'root-present-3' }),
    'present with a file lacking a path',
  )
  expectBlock(
    guard,
    makeExecution(
      'present',
      { files: [{ path: join(project, 'src', 'a.png') }, { path: join(project, 'src', 'b.png') }, {}] },
      { hostCwd: project, session: 'root-present-4' },
    ),
    'present with one unresolvable target',
  )
})

test('target extraction fails closed on present but non-string target keys', () => {
  const { project } = setup()
  buildGate(project)
  const { guard } = loadGuard()
  const validTarget = join(project, 'src', 'a.js')
  expectBlock(
    guard,
    makeExecution('write', { file_path: null }, { hostCwd: project, session: 'root-target-null' }),
    'null file_path',
  )
  expectBlock(
    guard,
    makeExecution('write', { path: 42 }, { hostCwd: project, session: 'root-target-number' }),
    'numeric path',
  )
  expectBlock(
    guard,
    makeExecution('write', { file_path: '   ' }, { hostCwd: project, session: 'root-target-blank' }),
    'whitespace file_path',
  )
  expectBlock(
    guard,
    makeExecution('write', { file_path: undefined }, { hostCwd: project, session: 'root-target-undefined' }),
    'present undefined file_path',
  )
  expectBlock(
    guard,
    makeExecution(
      'write',
      { file_path: validTarget, path: 42 },
      { hostCwd: project, session: 'root-target-mixed-keys' },
    ),
    'one valid key plus one invalid present key',
  )
  expectBlock(
    guard,
    makeExecution('delete', { path: null }, { hostCwd: project, session: 'root-target-delete-null' }),
    'null delete path',
  )
})

test('targets through a symlink or junction are rejected', (t) => {
  const { root, project } = setup()
  buildGate(project)
  const outside = join(root, 'outside')
  mkdirSync(outside, { recursive: true })
  const link = join(project, 'linked')
  try {
    symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    t.skip(`cannot create a directory link in this environment: ${error.message}`)
    return
  }
  try {
    const { guard } = loadGuard()
    const result = expectBlock(
      guard,
      makeExecution('write', { file_path: join(link, 'evil.txt') }, { hostCwd: project, session: 'root-link-1' }),
      'write through a link',
    )
    assert.match(result.reason, /symlink|junction/i)
    assert.equal(result.info?.code, 'TARGET_SYMLINK')
    expectAllow(
      guard,
      makeExecution('write', { file_path: join(project, 'src', 'normal.js') }, { hostCwd: project, session: 'root-link-2' }),
      'normal target in the same project',
    )
  } finally {
    try {
      if (process.platform === 'win32') rmdirSync(link)
      else unlinkSync(link)
    } catch {
      // Best effort link cleanup.
    }
  }
})

test('decision logs contain required fields but never full arguments or secrets', () => {
  const { root, home, project } = setup()
  const info = buildGate(project)
  const { guard } = loadGuard()
  const secret = 'SECRET-COMMAND-VALUE-XYZ'
  expectAllow(
    guard,
    makeExecution('read', { file_path: 'whatever' }, { hostCwd: project, session: 'root-log-1' }),
    'read',
  )
  expectAllow(
    guard,
    makeExecution('write', { file_path: join(project, 'src', 'a.js') }, { hostCwd: project, session: 'root-log-1' }),
    'write',
  )
  expectBlock(
    guard,
    makeExecution('pwsh', { command: secret }, { hostCwd: project, session: 'root-log-2' }),
    'shell without binding',
  )

  const records = readLogRecords(home)
  assert.ok(records.length >= 3)
  const writeRecord = records.find(
    (record) => record.tool === 'write' && record.decision === 'allow',
  )
  assert.ok(writeRecord)
  for (const field of [
    'time',
    'plugin',
    'tool',
    'decision',
    'reason',
    'missing',
    'targets',
    'projectRoot',
    'gatePath',
    'planSha256',
    'gateSha256',
    'sessionId',
    'rootSessionId',
    'parentSession',
    'build',
  ]) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(writeRecord, field),
      `log record must contain ${field}`,
    )
  }
  assert.equal(writeRecord.plugin, 'zskill-gate')
  assert.equal(writeRecord.sessionId, 'root-log-1')
  assert.equal(writeRecord.rootSessionId, 'root-log-1')
  assert.equal(writeRecord.parentSession, null)
  assert.ok(samePath(writeRecord.projectRoot, info.projectRoot))
  assert.ok(samePath(writeRecord.gatePath, info.gateFile))
  assert.equal(writeRecord.planSha256, info.planSha)
  assert.equal(writeRecord.gateSha256, sha256File(info.gateFile))
  assert.ok(Array.isArray(writeRecord.targets))
  assert.ok(writeRecord.targets.some((target) => samePath(target, join(project, 'src', 'a.js'))))
  assert.equal(typeof writeRecord.reason, 'string')
  assert.ok(Array.isArray(writeRecord.missing))
  assert.ok(!Number.isNaN(Date.parse(writeRecord.time)))

  const build = writeRecord.build
  assert.equal(build.package, '@local/zskill-work-always-on')
  assert.equal(build.version, '1.0.0')
  assert.ok(build.entry.endsWith('gate.js'))
  assert.equal(build.sourceSha256, sha256File(build.entry))
  assert.ok(Object.prototype.hasOwnProperty.call(build, 'dsh'))
  assert.equal(build.pid, process.pid)
  assert.ok(!Number.isNaN(Date.parse(build.processStartedAt)))

  for (const record of records) {
    assert.ok(!Object.prototype.hasOwnProperty.call(record, 'arguments'))
  }
  assert.ok(!readFileSync(join(home, 'zskill', 'logs', 'gate.jsonl'), 'utf8').includes(secret))

  const blockedShell = records.find(
    (record) => record.tool === 'pwsh' && record.decision === 'block',
  )
  assert.ok(blockedShell)
  assert.ok(blockedShell.missing.includes('binding'))

  const readRecord = records.find(
    (record) => record.tool === 'read' && record.decision === 'allow',
  )
  assert.ok(readRecord)
  assert.equal(readRecord.sessionId, 'root-log-1')

  // Logging is best effort: an unwritable log path must not change a decision.
  const blocker = join(root, 'log-blocker')
  writeFileSync(blocker, 'x')
  try {
    process.env.DSH_HOME = join(blocker, 'home')
    expectAllow(
      guard,
      makeExecution('read', {}, { hostCwd: project, session: 'root-log-3' }),
      'read with an unwritable log path',
    )
  } finally {
    process.env.DSH_HOME = home
  }
})
