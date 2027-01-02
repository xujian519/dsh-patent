// Real ToolRuntime contract tests: every call crosses the registry's argument
// and output-schema validation, so a tool whose returned keys exceed its
// declared output schema fails here instead of only in production.
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService, createDetachedSessionSync } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply, Config, inject, name } from '../src/index.ts'
import { readTeam } from '../src/state.ts'
import { captainTeam } from '../src/team-access.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'

let context: Context | undefined
const roots: string[] = []
let callSeq = 0

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await Promise.all(roots.map(root => rm(root, { recursive: true, force: true })))
  roots.length = 0
})

async function tmpWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'patent-teams-tool-contract-'))
  roots.push(dir)
  return dir
}

function fakeCaptain(id: string, cwd: string): Agent {
  const session = createDetachedSessionSync(SessionId(id), [], {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt: Date.now(),
    cwd,
    isSeeded: false,
  })
  const agent: Agent = {
    id: SessionId(id),
    session,
    model: { current: () => undefined, select: () => {} },
    options: { provider: 'spawn', model: 'deepseek-v4' },
    status: 'idle',
    ctx: new Context(),
    inbox: {
      nextTurn: [],
      nextStep: [],
      clear() {},
      append() {},
      prepend() {},
      replace: () => false,
      remove: () => false,
      splice: () => [],
    },
    cancel() {},
    whenIdle: () => Promise.resolve(),
    wake() {},
    runMaintenance: task => task(new AbortController().signal),
    send() {},
    followup() {},
    steer() {},
    inject() {},
  }
  return agent
}

async function mount(options: {
  approveCreation?: boolean
  approveClosure?: boolean
} = {}): Promise<Context> {
  const ctx = new Context()
  context = ctx
  let childSeq = 0
  ctx.provide('agents', { get: () => undefined })
  ctx.provide('llm', { resolveCallConfig: async (config: unknown) => config })
  ctx.provide('subagents', {
    getProvider: (name: string) => name === 'spawn'
      ? {
        name: 'spawn',
        capabilities: { persona: true, toolFilter: true },
        continuable: true,
        inheritsParentContext: false,
        start: async () => { throw new Error('unused') },
      }
      : undefined,
    list: () => ['spawn'],
    startActivation: async () => ({ childId: SessionId(`contract-member-${++childSeq}`), messageId: 'msg-1' }),
    listChildren: async () => [],
    listDescendants: async () => [],
    sendMessage: async () => 'msg',
  })
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  await ctx.use({
    name,
    inject,
    Config,
    apply: (c: Context) => {
      apply(c, Config({
        stateDir: '.patent-teams',
        ...options.approveCreation === undefined ? {} : { approveCreation: options.approveCreation },
        ...options.approveClosure === undefined ? {} : { approveClosure: options.approveClosure },
      }))
    },
  })
  return ctx
}

function call(ctx: Context, agent: Agent, tool: string, args: unknown) {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: ToolCallId(`call-${++callSeq}`),
    name: tool,
    arguments: args,
    agent,
  })
}

describe('patent-teams tool output contracts', () => {
  it('accepts create_task with a worker through the real tool runtime', async () => {
    const workspace = await tmpWorkspace()
    const ctx = await mount()
    const captain = fakeCaptain('captain-1', workspace)

    const created = await call(ctx, captain, 'patent_teams_create', { name: 'Alpha', description: 'goal' })
    expect(created.isError).toBe(false)

    const task = await call(ctx, captain, 'patent_teams_create_task', {
      subject: 'search prior art',
      worker: 'patent-search-commander',
    })
    expect(task.isError).toBe(false)
    if (task.isError) return
    expect(task.value).toMatchObject({
      subject: 'search prior art',
      status: 'pending',
      worker: 'patent-search-commander',
    })
    const rendered = task.content
      .map(block => block.type === 'text' ? block.text : '')
      .join('\n')
    expect(rendered).toContain('worker patent-search-commander')

    const state = await readTeam(join(workspace, '.patent-teams'), 'alpha')
    expect(state?.tasks).toHaveLength(1)
    expect(state?.tasks[0]?.worker).toBe('patent-search-commander')

    // The persisted team record is the source of truth: a retry after a
    // validation error must not be the only way the task exists.
    const raw = JSON.parse(await readFile(
      join(workspace, '.patent-teams', 'alpha', 'team.json'),
      'utf8',
    )) as { tasks: Array<{ worker?: string }> }
    expect(raw.tasks).toHaveLength(1)
    expect(raw.tasks[0]?.worker).toBe('patent-search-commander')
  })

  it('accepts create_task without a worker', async () => {
    const workspace = await tmpWorkspace()
    const ctx = await mount()
    const captain = fakeCaptain('captain-2', workspace)
    const created = await call(ctx, captain, 'patent_teams_create', { name: 'Beta' })
    expect(created.isError).toBe(false)
    const task = await call(ctx, captain, 'patent_teams_create_task', { subject: 'draft claims' })
    expect(task.isError).toBe(false)
    if (task.isError) return
    expect(task.value).not.toHaveProperty('worker')
  })

  it('runs update_task and status through the real tool runtime', async () => {
    const workspace = await tmpWorkspace()
    const ctx = await mount()
    const captain = fakeCaptain('captain-3', workspace)
    expect((await call(ctx, captain, 'patent_teams_create', { name: 'Alpha' })).isError).toBe(false)
    expect((await call(ctx, captain, 'patent_teams_create_task', { subject: 'draft' })).isError).toBe(false)

    const reassigned = await call(ctx, captain, 'patent_teams_reassign_task', {
      task_id: 't1',
      assignee: 'captain',
    })
    expect(reassigned.isError).toBe(false)

    const claimed = await call(ctx, captain, 'patent_teams_claim_task', { task_id: 't1' })
    expect(claimed.isError).toBe(false)
    if (claimed.isError) return
    const attemptId = (claimed.value as { attempt_id?: string }).attempt_id
    expect(attemptId).toBeTruthy()

    const started = await call(ctx, captain, 'patent_teams_update_task', {
      task_id: 't1',
      status: 'in_progress',
      attempt_id: attemptId,
    })
    expect(started.isError).toBe(false)
    const completed = await call(ctx, captain, 'patent_teams_update_task', {
      task_id: 't1',
      status: 'completed',
      output: 'done',
      attempt_id: attemptId,
    })
    expect(completed.isError).toBe(false)
    if (completed.isError) return
    expect(completed.value).toMatchObject({ status: 'completed', output: 'done' })

    const status = await call(ctx, captain, 'patent_teams_status', {})
    expect(status.isError).toBe(false)
    if (status.isError) return
    const text = status.content
      .map(block => block.type === 'text' ? block.text : '')
      .join('\n')
    expect(text).toContain('Team "Alpha"')
    expect(text).toContain('t1 [completed]')
  })

  it('names the legacy workspace state root when the default moved', async () => {
    const workspace = await tmpWorkspace()
    await mkdir(join(workspace, '.patent-teams'), { recursive: true })
    const captain = fakeCaptain('captain-legacy', workspace)
    await expect(captainTeam(captain, join(resolveDshHome(), 'patent-teams')))
      .rejects.toThrow(/旧版团队状态位于/)
  })

  it('reports the plain absent message when no legacy root exists or it is the configured root', async () => {
    const workspace = await tmpWorkspace()
    const captain = fakeCaptain('captain-none', workspace)
    await expect(captainTeam(captain, join(resolveDshHome(), 'patent-teams')))
      .rejects.toThrow(/not leading any team/)
    await expect(captainTeam(captain, '.patent-teams'))
      .rejects.toThrow(/not leading any team/)
  })
})

describe('patent-teams full tool runtime coverage', () => {
  it('executes all twelve tools successfully through the real tool runtime', async () => {
    const workspace = await tmpWorkspace()
    const ctx = await mount()
    const captain = fakeCaptain('captain-all', workspace)
    const execCall = (name: string, args: unknown) => call(ctx, captain, name, args)

    expect((await execCall('patent_teams_create', { name: 'Alpha', description: 'goal' })).isError).toBe(false)
    const added = await execCall('patent_teams_add_member', { name: 'alice' })
    expect(added.isError).toBe(false)
    if (added.isError) return
    expect(added.value).toMatchObject({ member_name: 'alice', status: 'idle' })
    expect((await execCall('patent_teams_create_task', { subject: 'work', assignee: 'alice' })).isError).toBe(false)
    const claimed = await execCall('patent_teams_claim_task', { task_id: 't1', assignee: 'alice' })
    expect(claimed.isError).toBe(false)
    if (claimed.isError) return
    expect(claimed.value).toMatchObject({ status: 'claimed', assignee: 'alice' })
    const reassigned = await execCall('patent_teams_reassign_task', { task_id: 't1', assignee: 'captain' })
    expect(reassigned.isError).toBe(false)
    const selfClaim = await execCall('patent_teams_claim_task', { task_id: 't1' })
    expect(selfClaim.isError).toBe(false)
    if (selfClaim.isError) return
    const attemptId = (selfClaim.value as { attempt_id?: string }).attempt_id
    expect(attemptId).toBeTruthy()
    const updated = await execCall('patent_teams_update_task', {
      task_id: 't1',
      status: 'completed',
      output: 'done',
      attempt_id: attemptId,
    })
    expect(updated.isError).toBe(false)
    if (updated.isError) return
    expect(updated.value).toMatchObject({ status: 'completed', output: 'done' })
    expect((await execCall('patent_teams_send_message', { to: 'alice', content: 'hello' })).isError).toBe(false)
    const waiting = execCall('patent_teams_wait', { timeout_ms: 10_000 })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect((await execCall('patent_teams_send_message', { to: 'alice', content: 'wake' })).isError).toBe(false)
    expect((await waiting).isError).toBe(false)
    expect((await execCall('patent_teams_status', {})).isError).toBe(false)
    expect((await execCall('patent_teams_archive', {})).isError).toBe(false)
    const removed = await execCall('patent_teams_remove_member', { name: 'alice' })
    expect(removed.isError).toBe(false)
    if (removed.isError) return
    expect(removed.value).toMatchObject({ member_name: 'alice', status: 'removed' })
    const deleted = await execCall('patent_teams_delete', {})
    expect(deleted.isError).toBe(false)
    if (deleted.isError) return
    expect(deleted.value).toEqual({ deleted: true, team_name: 'Alpha' })
  })

  it.each([
    ['patent_teams_create', {}],
    ['patent_teams_add_member', { name: 42 }],
    ['patent_teams_remove_member', {}],
    ['patent_teams_create_task', {}],
    ['patent_teams_reassign_task', { task_id: 't1' }],
    ['patent_teams_claim_task', {}],
    ['patent_teams_update_task', {}],
    ['patent_teams_send_message', { to: 42, content: 'x' }],
    ['patent_teams_wait', { timeout_ms: 'soon' }],
    ['patent_teams_wait', { timeout_ms: 30_000, until: 'sometimes' }],
    ['patent_teams_status', { detail: 'verbose' }],
    ['patent_teams_status', 'not-an-object'],
    ['patent_teams_archive', { team_id: 42 }],
    ['patent_teams_delete', 'not-an-object'],
  ])('rejects invalid arguments for %s through the real tool runtime', async (tool, args) => {
    const workspace = await tmpWorkspace()
    const ctx = await mount()
    const captain = fakeCaptain('captain-invalid', workspace)
    const result = await call(ctx, captain, tool, args)
    expect(result.isError).toBe(true)
  })

  it('fails closed at the tool layer when approval is enabled and no answerer is mounted', async () => {
    const workspace = await tmpWorkspace()
    const ctx = await mount({ approveCreation: true, approveClosure: true })
    const captain = fakeCaptain('captain-approval', workspace)
    const created = await call(ctx, captain, 'patent_teams_create', { name: 'Alpha' })
    expect(created.isError).toBe(true)
    const deleted = await call(ctx, captain, 'patent_teams_delete', {})
    expect(deleted.isError).toBe(true)
  })
})
