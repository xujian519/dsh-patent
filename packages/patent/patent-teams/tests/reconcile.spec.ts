// Cold-recovery reconciliation: a restart may leave a dead reassignment flag
// or an ownerless open task, and neither status nor wait may clean them, so
// every recovery rule here must clean exactly once, never touch a handoff this
// process is still settling, and never open an attempt on its own.
import { createDetachedSessionSync } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TeamState, TeamTask } from '../src/types.ts'
import { readTeam, writeTeam } from '../src/state.ts'
import { stateRootOf } from '../src/team-lock.ts'
import { makeService } from './support/service-harness.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

function fakeAgent(id: string, cwd: string, overrides: Partial<Agent> = {}): Agent {
  const session = createDetachedSessionSync(SessionId(id), [], {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt: Date.now(),
    cwd,
    isSeeded: false,
  })
  const agent = {
    id: SessionId(id),
    session,
    options: { provider: 'spawn', model: 'deepseek-v4' },
    status: 'idle',
    whenIdle: () => Promise.resolve(),
    steer: () => {},
    ...overrides,
  } as Agent
  return Object.assign(agent, { ctx: undefined })
}

function makeHarnessAgent(h: { agents: Map<string, Agent>; workspace: string }, id: string, overrides: Partial<Agent> = {}): Agent {
  const agent = fakeAgent(id, h.workspace, overrides)
  h.agents.set(id, agent)
  return agent
}

// Seeding uses real service calls, whose create kicks dispatch to an offline
// member through the supplied captain, so the seeded task is already claimed
// with attempt 1; the caller reopens the flags it wants on top of that.
async function seedTeam(
  h: Awaited<ReturnType<typeof makeService>>,
  captain: Agent,
  taskOverrides: Partial<TeamTask> = {},
): Promise<TeamTask> {
  await h.ctx.patentTeams.create(captain, 'Alpha')
  await h.ctx.patentTeams.addMember(captain, { name: 'alice' }, new AbortController().signal)
  await h.ctx.patentTeams.createTask(captain, { subject: 'work', assignee: 'alice' })
  const stateRoot = stateRootOf(h.workspace, h.stateDir)
  const team = (await readTeam(stateRoot, 'alpha'))!
  const task = Object.assign(team.tasks[0]!, taskOverrides)
  await writeTeam(stateRoot, team)
  return task
}

async function readTask(h: Awaited<ReturnType<typeof makeService>>): Promise<TeamTask> {
  const team = (await readTeam(stateRootOf(h.workspace, h.stateDir), 'alpha'))!
  return team.tasks[0]!
}

describe('service reconcile', () => {
  it('clears a dead handoff without opening an attempt, then dispatches once', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await seedTeam(h, captain, { reassigning: true, handoffId: 'stale-handoff' })
    const attemptBefore = (await readTask(h)).attempt
    // The seeding create kick lazy-started alice: the spawn (not sendMessage)
    // carried the assignment, and the task sits claimed under attempt 1.
    expect(h.sendMessage).toHaveBeenCalledTimes(0)
    const team = (await readTeam(stateRootOf(h.workspace, h.stateDir), 'alpha'))!
    expect(team.members.find(member => member.name === 'alice')?.id).not.toBe('')

    // Phase A: no live captain — the cleanup runs, the post-clean kick skips.
    const cleaned = await h.ctx.patentTeams.reconcile(h.workspace, 'alpha')
    expect(cleaned).toEqual({ clearedHandoffs: ['t1'], returnedToPool: [] })
    const task = await readTask(h)
    expect(task).toMatchObject({ status: 'pending', assignee: 'alice', reassigning: false })
    expect(task.handoffId).toBeUndefined()
    expect(task.attempt).toBe(attemptBefore)
    expect(h.sendMessage).toHaveBeenCalledTimes(0)

    // Phase B: the captain goes live — one reconcile dispatches once, now via
    // sendMessage because the member already spawned during seeding.
    h.agents.set('captain-1', captain)
    const dispatched = await h.ctx.patentTeams.reconcile(h.workspace, 'alpha')
    expect(dispatched).toEqual({ clearedHandoffs: [], returnedToPool: [] })
    expect(h.sendMessage).toHaveBeenCalledTimes(1)
    expect(await readTask(h)).toMatchObject({ status: 'claimed', assignee: 'alice' })
    expect((await readTask(h)).attempt).toBe((attemptBefore ?? 0) + 1)
  })

  it('does not re-dispatch a running member on a second reconcile', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await seedTeam(h, captain, { reassigning: true, handoffId: 'stale-handoff' })
    h.agents.set('captain-1', captain)
    await h.ctx.patentTeams.reconcile(h.workspace, 'alpha')
    expect(h.sendMessage).toHaveBeenCalledTimes(1)
    const attemptAfterFirst = (await readTask(h)).attempt

    // The first dispatch resumed the member; its live turn is running.
    makeHarnessAgent(h, 'member-1', { status: 'running' })
    const second = await h.ctx.patentTeams.reconcile(h.workspace, 'alpha')
    expect(second).toEqual({ clearedHandoffs: [], returnedToPool: [] })
    expect(h.sendMessage).toHaveBeenCalledTimes(1)
    const task = await readTask(h)
    expect(task.status).toBe('claimed')
    expect(task.attempt).toBe(attemptAfterFirst)
    expect(task.reassigning).toBe(false)
  })

  it('reports no changes for an unknown team', async () => {
    const h = await makeService()
    const cleaned = await h.ctx.patentTeams.reconcile(h.workspace, 'ghost')
    expect(cleaned).toEqual({ clearedHandoffs: [], returnedToPool: [] })
  })

  it('returns a dead handoff to the pool when its assignee was removed', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await seedTeam(h, captain, { reassigning: true, handoffId: 'stale-handoff' })
    const stateRoot = stateRootOf(h.workspace, h.stateDir)
    const team = (await readTeam(stateRoot, 'alpha'))!
    const alice = team.members.find(member => member.name === 'alice')!
    alice.status = 'removed'
    await writeTeam(stateRoot, team)
    // The dead flag clears, but the removed owner's direction drops: the task
    // returns to the shared pool instead of pointing at a gone member.
    const cleaned = await h.ctx.patentTeams.reconcile(h.workspace, 'alpha')
    expect(cleaned).toEqual({ clearedHandoffs: ['t1'], returnedToPool: [] })
    const task = await readTask(h)
    expect(task).toMatchObject({ status: 'pending', reassigning: false })
    expect(task.assignee).toBeUndefined()
  })

  it('leaves a handoff this process is settling untouched', async () => {
    const h = await makeService()
    const captain = makeHarnessAgent(h, 'captain-1')
    await seedTeam(h, captain)
    // Park the old owner mid-quiescence so the handoff stays in this process's set.
    const gate = Promise.withResolvers<undefined>()
    const enteredWait = Promise.withResolvers<undefined>()
    makeHarnessAgent(h, 'member-1', {
      status: 'running',
      whenIdle: () => {
        enteredWait.resolve(undefined)
        return gate.promise
      },
    })
    const first = h.ctx.patentTeams.reassignTask(captain, { task_id: 't1', assignee: 'captain' }, new AbortController().signal)
    await enteredWait.promise

    const result = await h.ctx.patentTeams.reconcile(h.workspace, 'alpha')
    expect(result).toEqual({ clearedHandoffs: [], returnedToPool: [] })
    expect(await readTask(h)).toMatchObject({ reassigning: true, assignee: 'captain' })

    gate.resolve(undefined)
    await first
  })

  it('returns an open task owned by a removed member to the pool', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await seedTeam(h, captain)
    h.agents.set('captain-1', captain)
    const stateRoot = stateRootOf(h.workspace, h.stateDir)
    const team = (await readTeam(stateRoot, 'alpha'))!
    team.members.find(member => member.name === 'alice')!.status = 'removed'
    await writeTeam(stateRoot, team)
    const attemptBefore = (await readTask(h)).attempt

    const result = await h.ctx.patentTeams.reconcile(h.workspace, 'alpha')
    expect(result).toEqual({ clearedHandoffs: [], returnedToPool: ['t1'] })
    const returned = await readTask(h)
    expect(returned).toMatchObject({ status: 'pending' })
    expect(returned.assignee).toBeUndefined()
    expect(returned.attemptId).toBeUndefined()
    expect(returned.attempt).toBe(attemptBefore)

    // Idempotent: the second pass finds nothing left to return.
    const second = await h.ctx.patentTeams.reconcile(h.workspace, 'alpha')
    expect(second).toEqual({ clearedHandoffs: [], returnedToPool: [] })
  })

  it('keeps a captain takeover direction through a dead handoff', async () => {
    const h = await makeService()
    const captain = fakeAgent('captain-1', h.workspace)
    await seedTeam(h, captain, { reassigning: true, handoffId: 'stale-handoff', assignee: 'captain' })
    h.agents.set('captain-1', captain)

    await h.ctx.patentTeams.reconcile(h.workspace, 'alpha')
    expect(await readTask(h)).toMatchObject({ status: 'pending', assignee: 'captain', reassigning: false })
  })
})

describe('mount reconcile', () => {
  it('sweeps an absolute state root and kicks once when the captain cold-resumes', async () => {
    const absoluteRoot = await mkdtemp(join(tmpdir(), 'patent-teams-reconcile-'))
    try {
      const seeded = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: false })
      const seedCaptain = makeHarnessAgent(seeded, 'captain-1')
      await seedTeam(seeded, seedCaptain, { reassigning: true, handoffId: 'stale-handoff' })

      const h = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: true })
      h.ctx.patentTeams.runMountReconcile()
      // The sweep cleaned the dead flag before any session exists.
      await vi.waitFor(() => expect(readTask(h)).resolves.toMatchObject({ status: 'pending', assignee: 'alice', reassigning: false }))
      // No dispatch yet: no captain is live, and none is armed until one is.
      expect(h.sendMessage).toHaveBeenCalledTimes(0)

      // The cold captain of the persisted team goes live in the new process.
      const coldCaptain = makeHarnessAgent(h, 'captain-1')
      h.ctx.emit('agent/status', { agent: coldCaptain, status: 'running' })
      await vi.waitFor(() => {
        expect(h.sendMessage).toHaveBeenCalledTimes(1)
      })
      expect(await readTask(h)).toMatchObject({ status: 'claimed', assignee: 'alice' })

      // One recovery kick per armed team: a second live turn does not re-kick.
      h.ctx.emit('agent/status', { agent: coldCaptain, status: 'running' })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(h.sendMessage).toHaveBeenCalledTimes(1)
    } finally {
      await rm(absoluteRoot, { recursive: true, force: true })
    }
  })

  it('warns and skips arming when one team fails to reconcile at mount', async () => {
    const absoluteRoot = await mkdtemp(join(tmpdir(), 'patent-teams-reconcile-'))
    try {
      const seeded = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: false })
      const seedCaptain = makeHarnessAgent(seeded, 'captain-1')
      await seedTeam(seeded, seedCaptain, { reassigning: true, handoffId: 'stale-handoff' })
      const { chmod } = await import('node:fs/promises')
      const teamDir = join(absoluteRoot, 'alpha')
      await chmod(teamDir, 0o555)
      const h = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: true })
      const warn = vi.spyOn(h.ctx.logger, 'warn')
      h.ctx.patentTeams.runMountReconcile()
      await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('mount reconcile of team')) })
      await chmod(teamDir, 0o755)
      // The failed team was never armed: its captain's live turn triggers nothing.
      h.ctx.emit('agent/status', { agent: makeHarnessAgent(h, 'captain-1'), status: 'running' })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(h.sendMessage).toHaveBeenCalledTimes(0)
      // A non-running status edge never triggers the armed reconcile either.
      h.ctx.emit('agent/status', { agent: makeHarnessAgent(h, 'captain-1'), status: 'idle' })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(h.sendMessage).toHaveBeenCalledTimes(0)
    } finally {
      await rm(absoluteRoot, { recursive: true, force: true })
    }
  })

  it('warns when the mount sweep cannot list the state root', async () => {
    // A file where the state root directory belongs fails the sweep's list
    // itself (ENOTDIR), before any team is reconciled: the sweep logs and
    // gives up instead of failing the mount.
    const parent = await mkdtemp(join(tmpdir(), 'patent-teams-reconcile-'))
    const blocker = join(parent, 'state-root-is-a-file')
    await writeFile(blocker, '')
    try {
      const h = await makeService({ stateDir: blocker, autoReconcileOnMount: true })
      const warn = vi.spyOn(h.ctx.logger, 'warn')
      h.ctx.patentTeams.runMountReconcile()
      await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('mount reconcile sweep failed')) })
      expect(h.sendMessage).toHaveBeenCalledTimes(0)
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  it('warns when the cold-resume reconcile of an armed team fails', async () => {
    const absoluteRoot = await mkdtemp(join(tmpdir(), 'patent-teams-reconcile-'))
    try {
      const seeded = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: false })
      const seedCaptain = makeHarnessAgent(seeded, 'captain-1')
      await seedTeam(seeded, seedCaptain, { reassigning: true, handoffId: 'stale-handoff' })
      const h = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: true })
      h.ctx.patentTeams.runMountReconcile()
      // The sweep's own cleanup both marks the sweep complete and arms the team.
      await vi.waitFor(() => expect(readTask(h)).resolves.toMatchObject({ reassigning: false }))
      // Fresh stale work exists by the time the captain cold-resumes.
      const team = (await readTeam(absoluteRoot, 'alpha'))!
      const task = team.tasks[0]!
      task.reassigning = true
      task.handoffId = 'left-behind-handoff'
      const { chmod } = await import('node:fs/promises')
      await writeTeam(absoluteRoot, team)
      // The armed reconcile's cleanup write fails on the frozen team directory.
      await chmod(join(absoluteRoot, 'alpha'), 0o555)
      try {
        const warn = vi.spyOn(h.ctx.logger, 'warn')
        h.ctx.emit('agent/status', { agent: makeHarnessAgent(h, 'captain-1'), status: 'running' })
        await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('cold-resume reconcile of team')) })
        // A non-running status edge never triggers the armed reconcile either.
        h.ctx.emit('agent/status', { agent: makeHarnessAgent(h, 'captain-1'), status: 'idle' })
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(h.sendMessage).toHaveBeenCalledTimes(0)
      } finally {
        await chmod(join(absoluteRoot, 'alpha'), 0o755)
      }
    } finally {
      await rm(absoluteRoot, { recursive: true, force: true })
    }
  })

  it('leaves persisted teams alone when autoReconcileOnMount is off', async () => {
    const absoluteRoot = await mkdtemp(join(tmpdir(), 'patent-teams-reconcile-'))
    try {
      const seeded = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: false })
      const seedCaptain = makeHarnessAgent(seeded, 'captain-1')
      await seedTeam(seeded, seedCaptain, { reassigning: true, handoffId: 'stale-handoff' })

      const h = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: false })
      const coldCaptain = makeHarnessAgent(h, 'captain-1')
      h.ctx.patentTeams.runMountReconcile()
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(await readTask(h)).toMatchObject({ reassigning: true })
      h.ctx.emit('agent/status', { agent: coldCaptain, status: 'running' })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(h.sendMessage).toHaveBeenCalledTimes(0)
    } finally {
      await rm(absoluteRoot, { recursive: true, force: true })
    }
  })

  it('does not sweep archived teams back into the active set', async () => {
    const absoluteRoot = await mkdtemp(join(tmpdir(), 'patent-teams-reconcile-'))
    try {
      const seeded = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: false })
      const seedCaptain = makeHarnessAgent(seeded, 'captain-1')
      await seedTeam(seeded, seedCaptain, { reassigning: true, handoffId: 'stale-handoff' })
      await seeded.ctx.patentTeams.delete(seedCaptain, new AbortController().signal)

      const h = await makeService({ stateDir: absoluteRoot, autoReconcileOnMount: false })
      const coldCaptain = makeHarnessAgent(h, 'captain-1')
      h.ctx.patentTeams.runMountReconcile()
      await new Promise(resolve => setTimeout(resolve, 20))
      // The archive strips live-attempt bookkeeping (revokeTaskAttempt) and
      // the sweep must not read the archived record back as active: the cold
      // captain's live turn dispatches nothing.
      const archived = JSON.parse(await readFile(join(absoluteRoot, 'archive', 'alpha', 'team.json'), 'utf8')) as TeamState
      expect(archived.tasks[0]!.reassigning).toBeUndefined()
      expect(await readTeam(absoluteRoot, 'alpha')).toBeUndefined()
      h.ctx.emit('agent/status', { agent: coldCaptain, status: 'running' })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(h.sendMessage).toHaveBeenCalledTimes(0)
    } finally {
      await rm(absoluteRoot, { recursive: true, force: true })
    }
  })
})
