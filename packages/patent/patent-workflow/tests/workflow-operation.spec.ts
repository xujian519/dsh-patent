import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import {
  StageHandlerRegistry,
  AtomRegistry,
  type StageHandler,
  type StageExecutor,
  type WorkflowManifest,
  type WorkflowOperationJournal,
  type WorkflowOperationRecord,
} from '@deepseek-ai/dsh-patent-core'
import PatentWorkflow, {
  DomainWorkflowOperationJournal,
  JsonFileWorkflowRunStore,
  runStageOnce,
  runWorkflow,
  workflowOperationBaseId,
  workflowOperationDomainSpec,
} from '@deepseek-ai/dsh-patent-workflow'

class MemoryOperationJournal implements WorkflowOperationJournal {
  readonly records = new Map<string, WorkflowOperationRecord>()
  async lookup(baseOperationId: string): Promise<WorkflowOperationRecord | undefined> {
    return this.records.get(baseOperationId)
  }
  async begin(record: WorkflowOperationRecord): Promise<void> {
    this.records.set(record.baseOperationId, record)
  }
  async complete(record: WorkflowOperationRecord): Promise<void> {
    this.records.set(record.baseOperationId, record)
  }
}

class FailReceiptJournal extends MemoryOperationJournal {
  failComplete = true

  override async complete(record: WorkflowOperationRecord): Promise<void> {
    if (this.failComplete) throw new Error('simulated receipt write failure')
    await super.complete(record)
  }
}

const manifest: WorkflowManifest = {
  id: 'workflow_operation_v1',
  name: 'workflow operation journal',
  caseType: 'review',
  stages: [
    { id: 'a', strategy: 'chain', description: 'first external stage' },
    { id: 'b', strategy: 'chain', description: 'second external stage' },
  ],
}

function started(baseOperationId: string): WorkflowOperationRecord {
  return {
    operationId: `${baseOperationId}:a0`,
    baseOperationId,
    runId: 'run-op',
    manifestId: manifest.id,
    stageId: 'a',
    attempt: 0,
    inputDigest: 'digest',
    plannedAction: 'executor',
    status: 'started',
  }
}

describe('workflow operation journal', () => {
  const roots: string[] = []
  afterEach(async () => {
    await Promise.allSettled(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  })

  it('stops on a started external operation and retries only after explicit caller confirmation', async () => {
    const journal = new MemoryOperationJournal()
    const base = workflowOperationBaseId('run-op', manifest.id, 'a', 0)
    await journal.begin(started(base))
    const executed: string[] = []
    const operationIds: Array<string | undefined> = []
    const executor = async (
      stage: { id: string },
      _ctx: unknown,
      _state: unknown,
      _signal?: AbortSignal,
      operation?: { operationId: string },
    ) => {
      executed.push(stage.id)
      operationIds.push(operation?.operationId)
      return `${stage.id}-result`
    }

    const unknown = await runWorkflow(manifest, { input: 'x' }, executor, {
      runId: 'run-op',
      operationJournal: journal,
    })
    expect(unknown).toMatchObject({
      completed: false,
      outcomeUnknown: { stageId: 'a', operationId: base },
      interrupted: { stageId: 'a' },
      recovery: { nextStageIndex: 0 },
    })
    expect(executed).toEqual([])

    const resumed = await runWorkflow(manifest, { input: 'x' }, executor, {
      runId: 'run-op-resume',
      operationJournal: journal,
      resumeFrom: unknown,
      retryUnknownOperations: [base],
    })
    expect(resumed.completed).toBe(true)
    expect(executed).toEqual(['a', 'b'])
    expect(operationIds).toEqual([`${base}:a1`, `${workflowOperationBaseId('run-op', manifest.id, 'b', 0)}:a0`])
    expect(journal.records.get(base)).toMatchObject({ status: 'completed', attempt: 1 })
  })

  it('replays a completed operation from its durable state changes without calling the adapter again', async () => {
    const journal = new MemoryOperationJournal()
    const base = workflowOperationBaseId('run-cache', manifest.id, 'a', 0)
    await journal.complete({
      ...started(base),
      runId: 'run-cache',
      status: 'completed',
      output: 'cached-output',
      stateChanges: { set: { a: 'cached-output', marker: 7 }, delete: [] },
      retries: 0,
    })
    const executed: string[] = []
    let observedMarker: unknown
    const result = await runWorkflow(manifest, { input: 'x' }, async (stage, _ctx, state) => {
      executed.push(stage.id)
      observedMarker = state['marker']
      return `${stage.id}-fresh`
    }, {
      runId: 'run-cache',
      operationJournal: journal,
    })

    expect(result.completed).toBe(true)
    expect(result.stages[0]?.output).toBe('cached-output')
    expect(executed).toEqual(['b'])
    expect(observedMarker).toBe(7)
  })

  it('persists an outcome-unknown interruption with its stable operation run identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-workflow-operation-store-'))
    roots.push(root)
    const journal = new MemoryOperationJournal()
    const base = workflowOperationBaseId('run-stored', manifest.id, 'a', 0)
    await journal.begin(started(base))
    const store = new JsonFileWorkflowRunStore(root)
    const result = await runWorkflow(manifest, {}, async () => 'unused', {
      runId: 'run-stored',
      operationJournal: journal,
      persist: store,
    })

    expect(result.outcomeUnknown).toMatchObject({ stageId: 'a', operationId: base })
    const loaded = await store.loadRun('run-stored')
    expect(loaded).toMatchObject({
      outcomeUnknown: { stageId: 'a', operationId: base },
      recovery: { operationRunId: 'run-stored', nextStageIndex: 0 },
    })
  })

  it('passes the stable invocation key to model, search, and executor adapters', async () => {
    const journal = new MemoryOperationJournal()
    const base = workflowOperationBaseId('run-id', 'm', 's1', 0)
    const seen: string[] = []
    const handler: StageHandler = {
      name: 'probe',
      category: 'extract',
      execute: async ({ provider }) => {
        await provider?.callLLM?.('prompt')
        await provider?.search?.('query')
        if (provider?.llm !== undefined) {
          for await (const _event of provider.llm.stream({ messages: [] })) {
            // drain
          }
        }
        return { result: 'ok' }
      },
    }
    const handlers = new StageHandlerRegistry()
    const atoms = new AtomRegistry()
    handlers.register(handler)
    atoms.register({ name: 'probe', description: 'probe', category: 'extract', inputSchema: [], outputSchema: ['result'] })
    await runStageOnce(
      { id: 's1', strategy: 'chain', description: 'probe', atom: 'probe' },
      {},
      {
        handlers,
        atoms,
        maxRetries: 0,
        ctx: {},
        runId: 'run-id',
        manifestId: 'm',
        operationBaseId: base,
        operationJournal: journal,
        provider: {
          callLLM: async (_prompt, opts) => {
            if (opts?.idempotencyKey !== undefined) seen.push(opts.idempotencyKey)
            return 'ok'
          },
          search: async (_query, opts) => {
            if (opts?.idempotencyKey !== undefined) seen.push(opts.idempotencyKey)
            return []
          },
          llm: {
            async *stream(request) {
              if (request.idempotencyKey !== undefined) seen.push(request.idempotencyKey)
              yield { type: 'done' }
            },
          },
        },
      },
    )
    const executorSeen: Array<{ operationId: string; baseOperationId: string; idempotencyKey: string } | undefined> = []
    await runStageOnce(
      { id: 's2', strategy: 'chain', description: 'executor' },
      {},
      {
        handlers: new StageHandlerRegistry(),
        atoms: new AtomRegistry(),
        maxRetries: 0,
        ctx: {},
        runId: 'run-id',
        manifestId: 'm',
        operationBaseId: workflowOperationBaseId('run-id', 'm', 's2', 0),
        operationJournal: journal,
        executor: async (_stage, _ctx, _state, _signal, operation) => {
          executorSeen.push(operation === undefined ? undefined : { ...operation })
          return 'ok'
        },
      },
    )

    expect(seen).toEqual([base, base, base])
    const executorBase = workflowOperationBaseId('run-id', 'm', 's2', 0)
    expect(executorSeen).toEqual([{
      operationId: `${executorBase}:a0`,
      baseOperationId: executorBase,
      idempotencyKey: executorBase,
    }])
  })

  it('keeps the idempotency key stable across an explicit unknown-operation retry', async () => {
    const retryManifest: WorkflowManifest = {
      id: 'retry_key_v1',
      name: 'retry key',
      caseType: 'review',
      stages: [
        { id: 'atom', strategy: 'chain', description: 'external model stage', atom: 'probe' },
        { id: 'executor', strategy: 'chain', description: 'external executor stage' },
      ],
    }
    const journal = new MemoryOperationJournal()
    const runId = 'run-retry-key'
    const atomBase = workflowOperationBaseId(runId, retryManifest.id, 'atom', 0)
    await journal.begin({ ...started(atomBase), runId, manifestId: retryManifest.id, stageId: 'atom' })
    const handlers = new StageHandlerRegistry()
    const atoms = new AtomRegistry()
    handlers.register({
      name: 'probe',
      category: 'extract',
      execute: async ({ provider }) => {
        await provider?.callLLM?.('prompt')
        return { result: 'ok' }
      },
    })
    atoms.register({ name: 'probe', description: 'probe', category: 'extract', inputSchema: [], outputSchema: ['result'] })
    const providerKeys: Array<string | undefined> = []
    const executorKeys: Array<{ operationId: string; idempotencyKey: string } | undefined> = []
    const result = await runWorkflow(retryManifest, {}, async (_stage, _ctx, _state, _signal, operation) => {
      executorKeys.push(operation === undefined ? undefined : {
        operationId: operation.operationId,
        idempotencyKey: operation.idempotencyKey,
      })
      return 'executor-result'
    }, {
      runId,
      handlers,
      atoms,
      operationJournal: journal,
      retryUnknownOperations: [atomBase],
      provider: {
        callLLM: async (_prompt, opts) => {
          providerKeys.push(opts?.idempotencyKey)
          return 'ok'
        },
      },
    })
    expect(result.completed).toBe(true)
    expect(providerKeys).toEqual([atomBase])
    expect(executorKeys).toEqual([{
      operationId: `${workflowOperationBaseId(runId, retryManifest.id, 'executor', 0)}:a0`,
      idempotencyKey: workflowOperationBaseId(runId, retryManifest.id, 'executor', 0),
    }])
    expect(journal.records.get(atomBase)).toMatchObject({ operationId: `${atomBase}:a1`, attempt: 1 })
  })

  it('rechecks the external effect before retrying after a receipt write failure', async () => {
    const journal = new FailReceiptJournal()
    const runId = 'receipt-failure'
    const oneStage: WorkflowManifest = {
      ...manifest,
      id: 'receipt_failure_v1',
      stages: [manifest.stages[0]!],
    }
    const base = workflowOperationBaseId(runId, oneStage.id, 'a', 0)
    const externalEffects: string[] = []
    const executor: StageExecutor = async (_stage, _ctx, _state, _signal, operation) => {
      const key = operation?.idempotencyKey
      if (key === undefined) throw new Error('missing idempotency key')
      if (!externalEffects.includes(key)) externalEffects.push(key)
      return 'external-result'
    }

    await expect(runWorkflow(oneStage, {}, executor, { runId, operationJournal: journal }))
      .rejects.toThrow('simulated receipt write failure')
    expect(externalEffects).toEqual([base])
    expect(journal.records.get(base)).toMatchObject({ status: 'started', attempt: 0 })

    const stopped = await runWorkflow(oneStage, {}, executor, { runId, operationJournal: journal })
    expect(stopped).toMatchObject({
      completed: false,
      outcomeUnknown: { operationId: base },
    })
    expect(externalEffects).toEqual([base])

    journal.failComplete = false
    const resumed = await runWorkflow(oneStage, {}, executor, {
      runId,
      operationJournal: journal,
      retryUnknownOperations: [base],
    })
    expect(resumed.completed).toBe(true)
    expect(externalEffects).toEqual([base])
    expect(journal.records.get(base)).toMatchObject({ status: 'completed', attempt: 1 })
  })

  it('persists operation receipts through the shared storage domain across journal instances', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-workflow-operation-'))
    roots.push(root)
    const ctx = new Context()
    try {
      await ctx.plugin(Storage)
      await ctx.plugin(
        { name: StorageJson.name, inject: StorageJson.inject, apply: StorageJson.apply, Config: StorageJson.Config },
        { root },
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
      const base = workflowOperationBaseId('persisted', manifest.id, 'a', 0)
      const first = new DomainWorkflowOperationJournal(ctx.storageDomain)
      await first.begin({ ...started(base), runId: 'persisted' })
      await first.close()

      const second = new DomainWorkflowOperationJournal(ctx.storageDomain)
      expect(await second.lookup(base)).toMatchObject({ status: 'started', attempt: 0 })
      await second.complete({
        ...started(base),
        runId: 'persisted',
        status: 'completed',
        output: 'persisted-result',
        stateChanges: { set: { a: 'persisted-result' }, delete: [] },
      })
      await second.close()

      const third = new DomainWorkflowOperationJournal(ctx.storageDomain)
      expect(await third.lookup(base)).toMatchObject({ status: 'completed', output: 'persisted-result' })
      await third.close()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('auto-wires a persistent operation journal when PatentWorkflow has storageDomain', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-workflow-operation-service-'))
    roots.push(root)
    const ctx = new Context()
    try {
      await ctx.plugin(Storage)
      await ctx.plugin(
        { name: StorageJson.name, inject: StorageJson.inject, apply: StorageJson.apply, Config: StorageJson.Config },
        { root },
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
      const fiber = await ctx.plugin(PatentWorkflow)
      const result = await ctx.patentWorkflow.runWorkflow(
        { ...manifest, id: 'auto_wired_v1' },
        {},
        async () => 'done',
      )
      expect(result.completed).toBe(true)
      await fiber.dispose()

      const domain = await ctx.storageDomain.open(workflowOperationDomainSpec)
      expect(domain.table('operations').size).toBe(2)
      await domain.close()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
