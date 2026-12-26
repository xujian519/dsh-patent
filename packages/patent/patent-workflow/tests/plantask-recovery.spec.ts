import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { buildSessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { createDetachedSessionSync, createLiveSession, prepareStoredSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageSqlite from '@deepseek-ai/dsh-storage-sqlite'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import PatentWorkflow, {
  type Config,
  type PatentAgent,
  type PatentApprovalSeam,
} from '@deepseek-ai/dsh-patent-workflow'
import {
  PLANTASK_RECOVERY_SCHEMA_VERSION,
  latestPlantaskRecoveryRecord,
  plantaskRecoveryDomainSpec,
  type PlantaskRecoveryRecord,
} from '../src/plantask-recovery.ts'

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  await Promise.allSettled(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.allSettled(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plantask-recovery-'))
  roots.push(root)
  return root
}

async function boot(root: string, config: Config = {}, backend: 'json' | 'sqlite' = 'json'): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  if (backend === 'json') {
    await ctx.plugin(
      { name: StorageJson.name, inject: StorageJson.inject, apply: StorageJson.apply, Config: StorageJson.Config },
      { root: join(root, 'storage') },
    )
  } else {
    await ctx.plugin(
      { name: StorageSqlite.name, inject: StorageSqlite.inject, apply: StorageSqlite.apply, Config: StorageSqlite.Config },
      { path: join(root, 'recovery.sqlite'), journalMode: 'wal' },
    )
  }
  await ctx.plugin(
    {
      name: StorageDomain.name,
      inject: StorageDomain.inject,
      apply: StorageDomain.apply,
      Config: StorageDomain.Config,
    },
    { backend },
  )
  const workflowConfig: Config = { recoveryDir: join(root, 'locks') }
  if (config.maxRounds !== undefined) workflowConfig.maxRounds = config.maxRounds
  if (config.planCompilation !== undefined) workflowConfig.planCompilation = config.planCompilation
  await ctx.plugin(PatentWorkflow, workflowConfig)
  return ctx
}

async function bootPersistent(root: string, config: Config = {}): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(
    { name: StorageJson.name, inject: StorageJson.inject, apply: StorageJson.apply, Config: StorageJson.Config },
    { root: join(root, 'storage') },
  )
  await ctx.plugin(
    {
      name: StorageDomain.name,
      inject: StorageDomain.inject,
      apply: StorageDomain.apply,
      Config: StorageDomain.Config,
    },
    { backend: 'json' },
  )
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(PersistedSessionDataService)
  const workflowConfig: Config = { recoveryDir: join(root, 'locks') }
  if (config.maxRounds !== undefined) workflowConfig.maxRounds = config.maxRounds
  if (config.planCompilation !== undefined) workflowConfig.planCompilation = config.planCompilation
  await ctx.plugin(PatentWorkflow, workflowConfig)
  return ctx
}

function agent(id: string, cwd = '/workspace/patent-a'): PatentAgent {
  const sessionId = SessionId(id)
  return {
    session: createDetachedSessionSync(sessionId, undefined, buildSessionHeader(sessionId, { cwd })),
  }
}

async function recoveryEvents(owner: PatentAgent): Promise<PlantaskRecoveryRecord[]> {
  const events = await owner.session.readEvents()
  return events
    .filter(event => event.type === 'patent/plantask-recovery')
    .map(event => event.data)
}

async function latestRecovery(owner: PatentAgent): Promise<PlantaskRecoveryRecord> {
  const latest = (await recoveryEvents(owner)).at(-1)
  if (latest === undefined) throw new Error('missing plantask recovery event')
  return latest
}

async function putRecoveryIndex(ctx: Context, record: PlantaskRecoveryRecord): Promise<void> {
  const domain = await ctx.storageDomain.open(plantaskRecoveryDomainSpec)
  try {
    await domain.table('records').put(record.matterKey, record)
  } finally {
    await domain.close()
  }
}

async function deleteRecoveryIndex(ctx: Context, record: PlantaskRecoveryRecord): Promise<void> {
  const domain = await ctx.storageDomain.open(plantaskRecoveryDomainSpec)
  try {
    await domain.table('records').delete(record.matterKey)
  } finally {
    await domain.close()
  }
}

describe('persisted plantask recovery', () => {
  it('returns the last recovery record for the requested matter from Session events', async () => {
    const first: PlantaskRecoveryRecord = {
      schemaVersion: PLANTASK_RECOVERY_SCHEMA_VERSION,
      matterKey: 'a'.repeat(64),
      workspaceId: '/workspace/events',
      matterId: 'case-events',
      sessionId: SessionId('owner-events'),
      plantaskRunId: 'run-1',
      state: 'awaiting_approval',
      tasks: [{ id: 't1', description: '步骤', hash: 'h1', status: 'pending' }],
      toRun: ['t1'],
      rounds: 0,
      maxRounds: 2,
      checkpointId: 'cp-1',
      generation: 1,
    }
    const other = { ...first, matterKey: 'b'.repeat(64), generation: 2 }
    const updated = { ...first, generation: 3, state: 'finished' as const }
    expect(latestPlantaskRecoveryRecord([
      { type: 'session/other', data: first },
      { type: 'patent/plantask-recovery', data: first },
      { type: 'patent/plantask-recovery', data: other },
      { type: 'patent/plantask-recovery', data: updated },
    ], first.matterKey)).toEqual(updated)
    expect(latestPlantaskRecoveryRecord([], first.matterKey)).toBeUndefined()
  })

  it('recovers a parked plan in its owner Session after a service restart', async () => {
    const root = await makeRoot()
    const owner = agent('owner-restart')
    const first = await boot(root)
    const paused = await first.patentWorkflow.runPlantask(owner, 'case-restart', ['步骤A', '步骤B'], { autoApprove: false })
    expect(paused).toMatchObject({ state: 'awaiting_approval', recovery: { generation: 1 } })
    expect(await latestRecovery(owner)).toMatchObject({
      schemaVersion: PLANTASK_RECOVERY_SCHEMA_VERSION,
      state: 'awaiting_approval',
      matterId: 'case-restart',
      sessionId: owner.session.id,
      generation: 1,
    })

    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)
    const second = await boot(root)
    const approved = await second.patentWorkflow.approve(owner, 'case-restart', {
      expectedGeneration: paused.recovery!.generation,
    })

    expect(approved).toMatchObject({
      state: 'executing',
      approvalOutcome: 'allowed-once',
      recovery: { generation: 2 },
    })
    expect(await latestRecovery(owner)).toMatchObject({ state: 'executing', rounds: 0, generation: 2 })
  })

  it('reopens a persisted Session in a new process context and finishes its pending plan', async () => {
    const root = await makeRoot()
    const sessionId = SessionId('owner-persisted-restart')
    const first = await bootPersistent(root)
    const original = await createLiveSession(first, { id: sessionId, meta: { cwd: '/workspace/persisted' } })
    const firstAgent: PatentAgent = { session: original }
    const parked = await first.patentWorkflow.runPlantask(firstAgent, 'case-persisted', ['持久化步骤'], { autoApprove: false })
    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)

    const second = await bootPersistent(root)
    const data = await second.sessionData.open(sessionId, { mode: 'write' })
    const restored = prepareStoredSession(second, data, { mode: 'restore' })
    await data.flush()
    const detach = second.sessions.enter(restored)
    second.sessions.announce(restored)
    try {
      const approved = await second.patentWorkflow.approve({ session: restored }, 'case-persisted', {
        expectedGeneration: parked.recovery!.generation,
      })
      expect(approved).toMatchObject({ state: 'executing', recovery: { generation: 2 } })
      await second.sessions.flush(restored)
      expect((await restored.readEvents()).filter(event => event.type === 'patent/plantask-recovery'))
        .toHaveLength(2)
    } finally {
      detach()
      await data.close()
    }
  })

  it('keeps planning rounds across restarts and enforces the persisted round cap', async () => {
    const root = await makeRoot()
    const owner = agent('owner-rounds')

    const first = await boot(root, { maxRounds: 2 })
    const parkedFirst = await first.patentWorkflow.runPlantask(owner, 'case-rounds', ['步骤1'], { autoApprove: false })
    const firstReject = await first.patentWorkflow.reject(owner, 'case-rounds', {
      expectedGeneration: parkedFirst.recovery!.generation,
      feedback: '第一轮反馈',
    })
    expect(firstReject.state).toBe('replanning')
    expect((await latestRecovery(owner)).rounds).toBe(1)
    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)

    const second = await boot(root, { maxRounds: 2 })
    const parkedSecond = await second.patentWorkflow.runPlantask(owner, 'case-rounds', ['步骤2'], { autoApprove: false })
    const secondReject = await second.patentWorkflow.reject(owner, 'case-rounds', {
      expectedGeneration: parkedSecond.recovery!.generation,
      feedback: '第二轮反馈',
    })
    expect(secondReject.state).toBe('replanning')
    expect((await latestRecovery(owner)).rounds).toBe(2)
    await second.fiber.dispose()
    contexts.splice(contexts.indexOf(second), 1)

    const third = await boot(root, { maxRounds: 2 })
    const parkedThird = await third.patentWorkflow.runPlantask(owner, 'case-rounds', ['步骤3'], { autoApprove: false })
    const capped = await third.patentWorkflow.reject(owner, 'case-rounds', {
      expectedGeneration: parkedThird.recovery!.generation,
      feedback: '第三轮反馈',
    })
    expect(capped).toMatchObject({ state: 'finished', roundCapExhausted: true })
    expect((await latestRecovery(owner)).rounds).toBe(0)
  })

  it('uses the same recovery protocol over the SQLite storage-domain route', async () => {
    const root = await makeRoot()
    const owner = agent('owner-sqlite')
    const first = await boot(root, {}, 'sqlite')
    const parked = await first.patentWorkflow.runPlantask(owner, 'case-sqlite', ['步骤A'], { autoApprove: false })
    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)

    const second = await boot(root, {}, 'sqlite')
    const approved = await second.patentWorkflow.approve(owner, 'case-sqlite', {
      expectedGeneration: parked.recovery!.generation,
    })
    expect(approved).toMatchObject({ state: 'executing', recovery: { generation: 2 } })
  })

  it('rejects an explicitly empty workspace identity', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    await expect(ctx.patentWorkflow.runPlantask(agent('owner-empty-workspace'), 'case-empty-workspace', ['步骤A'], {
      autoApprove: false,
      workspaceId: '   ',
    })).rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_INVALID' })
  })

  it('rejects decisions whose persisted event belongs to another Session', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-record-session')
    await ctx.patentWorkflow.runPlantask(owner, 'case-record-session', ['步骤A'], { autoApprove: false })
    const current = await latestRecovery(owner)
    const forged = agent('forged-record-session')
    forged.session.append('patent/plantask-recovery', { ...current, sessionId: SessionId('other-session') })

    await expect(ctx.patentWorkflow.approve(forged, 'case-record-session', { expectedGeneration: 1 }))
      .rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_OWNER_MISMATCH' })
  })

  it('rejects an owner decision when the pending index identifies another Session', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-index-other')
    await ctx.patentWorkflow.runPlantask(owner, 'case-index-other', ['步骤A'], { autoApprove: false })
    const current = await latestRecovery(owner)
    await putRecoveryIndex(ctx, { ...current, sessionId: SessionId('indexed-other-session') })

    await expect(ctx.patentWorkflow.approve(owner, 'case-index-other', { expectedGeneration: 1 }))
      .rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_OWNER_MISMATCH' })
  })

  it('rejects a new plan when the local pending record has no matching index', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-local-pending')
    await ctx.patentWorkflow.runPlantask(owner, 'case-local-pending', ['步骤A'], { autoApprove: false })
    await deleteRecoveryIndex(ctx, await latestRecovery(owner))

    await expect(ctx.patentWorkflow.runPlantask(owner, 'case-local-pending', ['步骤B'], { autoApprove: false }))
      .rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_PENDING' })
  })

  it('rejects a new plan when the same Session has an index ahead of its log', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-local-index-ahead')
    await ctx.patentWorkflow.runPlantask(owner, 'case-local-index-ahead', ['步骤A'], { autoApprove: false })
    const current = await latestRecovery(owner)
    await putRecoveryIndex(ctx, { ...current, generation: current.generation + 1 })

    await expect(ctx.patentWorkflow.runPlantask(owner, 'case-local-index-ahead', ['步骤B'], { autoApprove: false }))
      .rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_CONFLICT' })
  })

  it('rejects a new plan when the pending index names the current Session whose log is missing', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const original = agent('owner-index-without-log')
    await ctx.patentWorkflow.runPlantask(original, 'case-index-without-log', ['步骤A'], { autoApprove: false })
    const record = await latestRecovery(original)
    const reopenedWithoutLog = agent(String(record.sessionId))

    await expect(ctx.patentWorkflow.runPlantask(reopenedWithoutLog, 'case-index-without-log', ['步骤B'], {
      autoApprove: false,
    })).rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_PENDING' })
  })

  it('uses a non-pending indexed record to advance generations from a fresh Session', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-index-fresh')
    const parked = await ctx.patentWorkflow.runPlantask(owner, 'case-index-fresh', ['步骤A'], { autoApprove: false })
    await ctx.patentWorkflow.approve(owner, 'case-index-fresh', { expectedGeneration: parked.recovery!.generation })
    const current = await latestRecovery(owner)
    const fresh = agent('fresh-session-index')

    const next = await ctx.patentWorkflow.runPlantask(fresh, 'case-index-fresh', ['步骤B'], { autoApprove: false })
    expect(next.recovery?.generation).toBe(current.generation + 1)
  })

  it('uses a newer non-pending index owned by another Session when the local log is older', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-local-older')
    const first = await ctx.patentWorkflow.runPlantask(owner, 'case-local-older', ['步骤A'], { autoApprove: false })
    await ctx.patentWorkflow.approve(owner, 'case-local-older', { expectedGeneration: first.recovery!.generation })
    const local = await latestRecovery(owner)
    await putRecoveryIndex(ctx, {
      ...local,
      sessionId: SessionId('newer-other-session'),
      generation: local.generation + 2,
    })

    const next = await ctx.patentWorkflow.runPlantask(owner, 'case-local-older', ['步骤B'], { autoApprove: false })
    expect(next.recovery?.generation).toBe(local.generation + 3)
  })

  it('keeps the newer local generation when another Session has an older non-pending index', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-local-newer')
    const first = await ctx.patentWorkflow.runPlantask(owner, 'case-local-newer', ['步骤A'], { autoApprove: false })
    await ctx.patentWorkflow.approve(owner, 'case-local-newer', { expectedGeneration: first.recovery!.generation })
    const local = await latestRecovery(owner)
    await putRecoveryIndex(ctx, {
      ...local,
      sessionId: SessionId('older-other-session'),
      generation: local.generation - 1,
    })

    const next = await ctx.patentWorkflow.runPlantask(owner, 'case-local-newer', ['步骤B'], { autoApprove: false })
    expect(next.recovery?.generation).toBe(local.generation + 1)
  })

  it('rejects a new plan when another owner Session persists a pending record', async () => {
    const root = await makeRoot()
    const sessionId = SessionId('owner-read-persisted')
    const first = await bootPersistent(root)
    const original = await createLiveSession(first, { id: sessionId, meta: { cwd: '/workspace/persisted-owner' } })
    await first.patentWorkflow.runPlantask({ session: original }, 'case-read-persisted', ['步骤A'], { autoApprove: false })
    await first.sessions.flush(original)
    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)

    const second = await bootPersistent(root)
    const contender = agent('contender-persisted', '/workspace/persisted-owner')
    await expect(second.patentWorkflow.runPlantask(contender, 'case-read-persisted', ['步骤B'], {
      autoApprove: false,
    })).rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_PENDING' })
  })

  it('rejects a new plan when a persisted owner log is behind a pending index', async () => {
    const root = await makeRoot()
    const sessionId = SessionId('owner-behind-index')
    const first = await bootPersistent(root)
    const original = await createLiveSession(first, { id: sessionId, meta: { cwd: '/workspace/behind-index' } })
    const parked = await first.patentWorkflow.runPlantask({ session: original }, 'case-behind-index', ['步骤A'], { autoApprove: false })
    const pending = await latestRecovery({ session: original })
    await first.patentWorkflow.approve({ session: original }, 'case-behind-index', {
      expectedGeneration: parked.recovery!.generation,
    })
    const executing = await latestRecovery({ session: original })
    await first.sessions.flush(original)
    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)

    const second = await bootPersistent(root)
    await putRecoveryIndex(second, { ...pending, generation: executing.generation + 1 })
    await expect(second.patentWorkflow.runPlantask(
      agent('contender-behind-index', '/workspace/behind-index'),
      'case-behind-index',
      ['步骤B'],
      { autoApprove: false },
    )).rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_CONFLICT' })
  })

  it('continues from a persisted non-pending owner log behind a pending index', async () => {
    const root = await makeRoot()
    const sessionId = SessionId('owner-persisted-executing')
    const first = await bootPersistent(root)
    const original = await createLiveSession(first, { id: sessionId, meta: { cwd: '/workspace/persisted-executing' } })
    const parked = await first.patentWorkflow.runPlantask({ session: original }, 'case-persisted-executing', ['步骤A'], {
      autoApprove: false,
    })
    const pending = await latestRecovery({ session: original })
    await first.patentWorkflow.approve({ session: original }, 'case-persisted-executing', {
      expectedGeneration: parked.recovery!.generation,
    })
    const executing = await latestRecovery({ session: original })
    await first.sessions.flush(original)
    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)

    const second = await bootPersistent(root)
    await putRecoveryIndex(second, { ...pending, generation: executing.generation })
    const next = await second.patentWorkflow.runPlantask(
      agent('contender-persisted-executing', '/workspace/persisted-executing'),
      'case-persisted-executing',
      ['步骤B'],
      { autoApprove: false },
    )
    expect(next.recovery?.generation).toBe(executing.generation + 1)
  })

  it('reports a pending owner as unavailable when Session persistence is absent or cannot find it', async () => {
    const root = await makeRoot()
    const sessionId = SessionId('owner-missing-persisted')
    const first = await bootPersistent(root)
    const original = await createLiveSession(first, { id: sessionId, meta: { cwd: '/workspace/missing-persisted' } })
    await first.patentWorkflow.runPlantask({ session: original }, 'case-missing-persisted', ['步骤A'], {
      autoApprove: false,
    })
    const record = await latestRecovery({ session: original })
    await first.sessions.flush(original)
    await first.fiber.dispose()
    contexts.splice(contexts.indexOf(first), 1)

    const second = await bootPersistent(root)
    await putRecoveryIndex(second, { ...record, sessionId: SessionId('unknown-session') })
    await expect(second.patentWorkflow.runPlantask(
      agent('contender-missing-persisted', '/workspace/missing-persisted'),
      'case-missing-persisted',
      ['步骤B'],
      { autoApprove: false },
    )).rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_PENDING' })
  })

  it('wraps a non-not-found persistence read failure as a recovery conflict', async () => {
    const root = await makeRoot()
    const ctx = await bootPersistent(root)
    const owner = agent('owner-persistence-error', '/workspace/persistence-error')
    await ctx.patentWorkflow.runPlantask(owner, 'case-persistence-error', ['步骤A'], { autoApprove: false })
    const record = await latestRecovery(owner)
    await putRecoveryIndex(ctx, { ...record, sessionId: SessionId('other-session-persistence-error') })
    vi.spyOn(ctx.sessionPersistence, 'open').mockRejectedValueOnce(new Error('disk read failed'))

    await expect(ctx.patentWorkflow.runPlantask(
      agent('contender-persistence-error', '/workspace/persistence-error'),
      'case-persistence-error',
      ['步骤B'],
      { autoApprove: false },
    )).rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_CONFLICT' })
  })

  it('uses a live owner Session to reconcile a pending recovery index', async () => {
    const root = await makeRoot()
    const ctx = await bootPersistent(root)
    const sessionId = SessionId('owner-live-reconcile')
    const live = await createLiveSession(ctx, { id: sessionId, meta: { cwd: '/workspace/live-reconcile' } })
    await ctx.patentWorkflow.runPlantask({ session: live }, 'case-live-reconcile', ['步骤A'], { autoApprove: false })
    const record = await latestRecovery({ session: live })
    live.append('patent/plantask-recovery', { ...record, state: 'finished', generation: 2 })

    const next = await ctx.patentWorkflow.runPlantask(
      agent('contender-live-reconcile', '/workspace/live-reconcile'),
      'case-live-reconcile',
      ['步骤B'],
      { autoApprove: false },
    )
    expect(next.recovery?.generation).toBe(3)
  })

  it('rejects another Session that tries to decide the owner plan', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-other-session')
    const intruder = agent('intruder-same-workspace')
    await ctx.patentWorkflow.runPlantask(owner, 'case-owned', ['步骤A'], { autoApprove: false })

    await expect(ctx.patentWorkflow.approve(intruder, 'case-owned', { expectedGeneration: 1 })).rejects.toMatchObject({
      code: 'PLANTASK_RECOVERY_OWNER_MISMATCH',
    })
    await expect(ctx.patentWorkflow.runPlantask(intruder, 'case-owned', ['覆盖步骤'], { autoApprove: false }))
      .rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_PENDING' })
  })

  it('rebuilds a missing storage-domain index from the owner Session log', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-index-rebuild')
    await ctx.patentWorkflow.runPlantask(owner, 'case-index', ['步骤A'], { autoApprove: false })
    const persisted = await latestRecovery(owner)

    const deleting = await ctx.storageDomain.open(plantaskRecoveryDomainSpec)
    await deleting.table('records').delete(persisted.matterKey)
    await deleting.close()

    const approved = await ctx.patentWorkflow.approve(owner, 'case-index', { expectedGeneration: persisted.generation })
    expect(approved.state).toBe('executing')
    const rebuilt = await ctx.storageDomain.open(plantaskRecoveryDomainSpec)
    expect(rebuilt.table('records').get(persisted.matterKey)).toMatchObject({
      state: 'executing',
      generation: 2,
      sessionId: owner.session.id,
    })
    await rebuilt.close()
  })

  it('keeps durable Session authority when the recovery index write fails', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-index-failure')
    const originalOpen = ctx.storageDomain.open.bind(ctx.storageDomain)
    let indexFailure: unknown = new Error('simulated index write failure')
    const opening = vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec) => {
      const domain = await originalOpen(spec)
      if (spec.name !== plantaskRecoveryDomainSpec.name) return domain
      return new Proxy(domain, {
        get(target, property, receiver): unknown {
          if (property === 'table') {
            return (name: Parameters<typeof target.table>[0]) => {
              const table = target.table(name)
              return new Proxy(table, {
                get(tableTarget, tableProperty, tableReceiver): unknown {
                  if (tableProperty === 'put') {
                    return async (): Promise<void> => {
                      throw indexFailure
                    }
                  }
                  return Reflect.get(tableTarget, tableProperty, tableReceiver)
                },
              })
            }
          }
          return Reflect.get(target, property, receiver)
        },
      })
    })

    const parked = await ctx.patentWorkflow.runPlantask(owner, 'case-index-failure', ['步骤A'], { autoApprove: false })
    expect(parked.recovery?.indexWarning).toContain('simulated index write failure')
    expect(await latestRecovery(owner)).toMatchObject({ state: 'awaiting_approval', generation: 1 })
    indexFailure = 'simulated string index failure'
    const second = await ctx.patentWorkflow.runPlantask(owner, 'case-index-string-failure', ['步骤A'], {
      autoApprove: false,
    })
    expect(second.recovery?.indexWarning).toContain('simulated string index failure')
    opening.mockRestore()

    const approved = await ctx.patentWorkflow.approve(owner, 'case-index-failure', {
      expectedGeneration: parked.recovery!.generation,
    })
    expect(approved.recovery?.indexWarning).toBeUndefined()
    expect(approved).toMatchObject({ state: 'executing', recovery: { generation: 2 } })
    const rebuilt = await ctx.storageDomain.open(plantaskRecoveryDomainSpec)
    const records = rebuilt.table('records')
    const [key] = records.keys()
    expect(key).toBeDefined()
    expect(records.get(key!)).toMatchObject({ state: 'executing', generation: 2 })
    await rebuilt.close()
  })

  it('keeps the same caseId independent across different workspaces', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const left = agent('owner-left', '/workspace/left')
    const right = agent('owner-right', '/workspace/right')
    const leftPlan = await ctx.patentWorkflow.runPlantask(left, 'shared-case', ['左侧步骤'], { autoApprove: false })
    await ctx.patentWorkflow.runPlantask(right, 'shared-case', ['右侧步骤'], { autoApprove: false })

    expect((await latestRecovery(left)).workspaceId).toBe('/workspace/left')
    expect((await latestRecovery(right)).workspaceId).toBe('/workspace/right')
    expect((await ctx.patentWorkflow.approve(left, 'shared-case', {
      expectedGeneration: leftPlan.recovery!.generation,
    })).state).toBe('executing')
    expect(await latestRecovery(right)).toMatchObject({ state: 'awaiting_approval', sessionId: right.session.id })
  })

  it('requires an explicit workspace when one Session holds the same caseId in multiple workspaces', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-multiple-workspaces')
    await ctx.patentWorkflow.runPlantask(owner, 'ambiguous-case', ['左侧步骤'], {
      autoApprove: false,
      workspaceId: '/workspace/left',
    })
    const right = await ctx.patentWorkflow.runPlantask(owner, 'ambiguous-case', ['右侧步骤'], {
      autoApprove: false,
      workspaceId: '/workspace/right',
    })

    await expect(ctx.patentWorkflow.approve(owner, 'ambiguous-case', {
      expectedGeneration: right.recovery!.generation,
    })).rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_CONFLICT' })

    const approved = await ctx.patentWorkflow.approve(owner, 'ambiguous-case', {
      expectedGeneration: right.recovery!.generation,
      workspaceId: '/workspace/right',
    })
    expect(approved.state).toBe('executing')
    const records = await recoveryEvents(owner)
    expect(records.filter(record => record.workspaceId === '/workspace/left')).toEqual([
      expect.objectContaining({ state: 'awaiting_approval' }),
    ])
    expect(records.filter(record => record.workspaceId === '/workspace/right').at(-1))
      .toMatchObject({ state: 'executing', generation: 2 })
  })

  it('rejects stale generations for both approval decisions', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-stale-decision')
    const parked = await ctx.patentWorkflow.runPlantask(owner, 'case-stale', ['步骤A'], { autoApprove: false })
    await ctx.patentWorkflow.reject(owner, 'case-stale', {
      expectedGeneration: parked.recovery!.generation,
      feedback: '先修订',
    })
    const current = await ctx.patentWorkflow.runPlantask(owner, 'case-stale', ['步骤B'], { autoApprove: false })
    const stale = { expectedGeneration: parked.recovery!.generation }

    await expect(ctx.patentWorkflow.approve(owner, 'case-stale', stale)).rejects.toMatchObject({
      code: 'PLANTASK_RECOVERY_CONFLICT',
    })
    await expect(ctx.patentWorkflow.reject(owner, 'case-stale', stale)).rejects.toMatchObject({
      code: 'PLANTASK_RECOVERY_CONFLICT',
    })
    expect((await latestRecovery(owner)).generation).toBe(current.recovery!.generation)
  })

  it('rejects invalid decision metadata before consulting recovery state', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-invalid-decision')

    await expect(ctx.patentWorkflow.approve(owner, 'missing-case', { expectedGeneration: 0 }))
      .rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_INVALID' })
    await expect(ctx.patentWorkflow.reject(owner, 'missing-case', { expectedGeneration: 1.5 }))
      .rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_INVALID' })
    await expect(ctx.patentWorkflow.reject(owner, 'missing-case', {
      expectedGeneration: 1,
      workspaceId: '   ',
    })).rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_INVALID' })
  })

  it('uses a host-supplied canonical workspace identity and finds it on later decisions', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-stable-workspace', '/tmp/ephemeral-session-path')
    const parked = await ctx.patentWorkflow.runPlantask(owner, 'case-stable', ['步骤A'], {
      autoApprove: false,
      workspaceId: 'workspace:canonical-id',
    })

    const record = await latestRecovery(owner)
    expect(record.workspaceId).toBe('workspace:canonical-id')
    expect((await ctx.patentWorkflow.approve(owner, 'case-stable', {
      expectedGeneration: parked.recovery!.generation,
    })).state).toBe('executing')
    expect((await latestRecovery(owner)).matterKey).toBe(record.matterKey)
  })

  it('fails closed without overwriting when the index is ahead of the owner Session', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-index-ahead')
    await ctx.patentWorkflow.runPlantask(owner, 'case-ahead', ['步骤A'], { autoApprove: false })
    const current = await latestRecovery(owner)
    const ahead: PlantaskRecoveryRecord = { ...current, generation: current.generation + 5 }
    const domain = await ctx.storageDomain.open(plantaskRecoveryDomainSpec)
    await domain.table('records').put(current.matterKey, ahead)
    await domain.close()
    const before = (await recoveryEvents(owner)).length

    await expect(ctx.patentWorkflow.approve(owner, 'case-ahead', { expectedGeneration: current.generation })).rejects.toMatchObject({
      code: 'PLANTASK_RECOVERY_CONFLICT',
    })
    expect((await recoveryEvents(owner)).length).toBe(before)
  })

  it('fails loudly on a malformed recovery event instead of trusting a partial record', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-corrupt-event')
    await ctx.patentWorkflow.runPlantask(owner, 'case-corrupt', ['步骤A'], { autoApprove: false })
    const current = await latestRecovery(owner)
    owner.session.append('patent/plantask-recovery', { ...current, unexpected: true } as never)

    await expect(ctx.patentWorkflow.approve(owner, 'case-corrupt', { expectedGeneration: current.generation })).rejects.toMatchObject({
      code: 'PLANTASK_RECOVERY_CORRUPT',
    })
  })

  it('reports a structured failure when storageDomain is not mounted', async () => {
    const root = await makeRoot()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(PatentWorkflow, { recoveryDir: join(root, 'locks') })
    await expect(ctx.patentWorkflow.runPlantask(agent('owner-no-storage'), 'case-no-storage', ['步骤A'], { autoApprove: false }))
      .rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_UNAVAILABLE' })
  })

  it('serializes concurrent decisions across independent service contexts', async () => {
    const root = await makeRoot()
    const owner = agent('owner-race')
    const first = await boot(root)
    const second = await boot(root)
    const parked = await first.patentWorkflow.runPlantask(owner, 'case-race', ['步骤A'], { autoApprove: false })

    const outcomes = await Promise.allSettled([
      first.patentWorkflow.approve(owner, 'case-race', { expectedGeneration: parked.recovery!.generation }),
      second.patentWorkflow.approve(owner, 'case-race', { expectedGeneration: parked.recovery!.generation }),
    ])
    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1)
    const rejected = outcomes.find(outcome => outcome.status === 'rejected')
    expect(rejected?.status).toBe('rejected')
    if (rejected?.status === 'rejected') {
      expect(rejected.reason).toMatchObject({ code: 'PLANTASK_RECOVERY_CONFLICT' })
    }
    expect((await recoveryEvents(owner)).filter(record => record.state === 'executing')).toHaveLength(1)
  })

  it('does not treat legacy patent/plantask observations as recovery authority', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-legacy')
    owner.session.append('patent/plantask', {
      caseId: 'legacy-case',
      state: 'awaiting_approval',
      tasks: [{ id: 'task-1', description: '旧步骤', hash: 'abc', status: 'pending' }],
    })
    await expect(ctx.patentWorkflow.approve(owner, 'legacy-case', { expectedGeneration: 1 })).rejects.toMatchObject({
      code: 'PLANTASK_RECOVERY_NOT_FOUND',
    })
    expect(await recoveryEvents(owner)).toEqual([])
  })

  it('marks a failed approval request terminal so the case can be retried', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-approval-failure')
    ctx.provide('approval', { request: async () => { throw new Error('approval unavailable') } })

    await expect(ctx.patentWorkflow.runPlantask(owner, 'case-failure', ['步骤A']))
      .rejects.toThrow('approval unavailable')
    expect(await latestRecovery(owner)).toMatchObject({
      state: 'finished',
      rounds: 0,
      operation: { kind: 'approval-request', status: 'failed' },
    })
    const retry = await ctx.patentWorkflow.runPlantask(owner, 'case-failure', ['步骤B'], { autoApprove: false })
    expect(retry.state).toBe('awaiting_approval')
  })

  it('records a failed approval request without inventing an operation field', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-approval-without-operation')
    const approval: PatentApprovalSeam = {
      request: async ({ agent: requestingAgent }) => {
        const events = await requestingAgent.session.readEvents()
        const current = events
          .filter(event => event.type === 'patent/plantask-recovery')
          .at(-1)?.data
        if (current === undefined) throw new Error('missing recovery event')
        const withoutOperation = { ...current }
        delete withoutOperation.operation
        requestingAgent.session.append('patent/plantask-recovery', withoutOperation)
        throw new Error('approval failed after history rewrite')
      },
    }
    ctx.provide('approval', approval)

    await expect(ctx.patentWorkflow.runPlantask(owner, 'case-without-operation', ['步骤A']))
      .rejects.toThrow('approval failed after history rewrite')
    const finished = await latestRecovery(owner)
    expect(finished.state).toBe('finished')
    expect(finished).not.toHaveProperty('operation')
  })

  it('keeps the original approval failure when recording that failure cannot flush', async () => {
    const root = await makeRoot()
    const ctx = await bootPersistent(root)
    const owner = await createLiveSession(ctx, {
      id: SessionId('owner-approval-flush-failure'),
      meta: { cwd: '/workspace/approval-flush-failure' },
    })
    let failFlush = false
    const originalFlush = ctx.sessions.flush.bind(ctx.sessions)
    vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (failFlush) throw new Error('persistence unavailable')
      return await originalFlush(session)
    })
    ctx.provide('approval', {
      request: async () => {
        failFlush = true
        throw new Error('approval provider rejected')
      },
    })

    await expect(ctx.patentWorkflow.runPlantask({ session: owner }, 'case-approval-flush-failure', ['步骤A']))
      .rejects.toThrow('approval provider rejected')
    expect(await latestRecovery({ session: owner })).toMatchObject({ state: 'finished' })
  })

  it('does not rewrite a pending request after the owner already decided', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-approval-race')
    const asked = Promise.withResolvers<undefined>()
    const failure = Promise.withResolvers<never>()
    ctx.provide('approval', {
      request: async () => {
        asked.resolve(undefined)
        return await failure.promise
      },
    })
    const running = ctx.patentWorkflow.runPlantask(owner, 'case-approval-race', ['步骤A'])
    await asked.promise
    await ctx.patentWorkflow.approve(owner, 'case-approval-race', { expectedGeneration: 1 })
    failure.reject(new Error('approval transport failed'))

    await expect(running).rejects.toThrow('approval transport failed')
    expect(await latestRecovery(owner)).toMatchObject({ state: 'executing', generation: 2 })
  })

  it('does not overwrite a decision made while an approval request was pending', async () => {
    const root = await makeRoot()
    const ctx = await boot(root)
    const owner = agent('owner-outcome-unknown')
    const asked = Promise.withResolvers<undefined>()
    const answer = Promise.withResolvers<'rejected'>()
    ctx.provide('approval', {
      request: async () => {
        asked.resolve(undefined)
        return await answer.promise
      },
    })

    const running = ctx.patentWorkflow.runPlantask(owner, 'case-unknown', ['步骤A'])
    await asked.promise
    expect(await latestRecovery(owner)).toMatchObject({
      state: 'awaiting_approval',
      operation: { kind: 'approval-request', status: 'started' },
    })

    const manual = await ctx.patentWorkflow.approve(owner, 'case-unknown', { expectedGeneration: 1 })
    expect(manual).toMatchObject({ state: 'executing', recovery: { recoveredOutcomeUnknown: true } })
    answer.resolve('rejected')
    await expect(running).rejects.toMatchObject({ code: 'PLANTASK_RECOVERY_CONFLICT' })
    expect((await recoveryEvents(owner)).filter(record => record.state === 'executing')).toHaveLength(1)
  })
})
