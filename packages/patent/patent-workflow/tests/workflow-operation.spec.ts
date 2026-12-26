import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import {
  StageHandlerRegistry,
  AtomRegistry,
  DEGRADED_ERROR_KEY,
  DEGRADED_RETRYABLE_KEY,
  InterruptStageError,
  REVISION_SIGNALS_KEY,
  StageCancelledError,
  type StageHandler,
  type StageExecutor,
  type StageProvider,
  type WorkflowManifest,
  type WorkflowOperationJournal,
  type WorkflowOperationRecord,
} from '@deepseek-ai/dsh-patent-core'
import PatentWorkflow, {
  JsonFileWorkflowRunStore,
  runStageOnce,
  runWorkflow,
} from '@deepseek-ai/dsh-patent-workflow'
import {
  DomainWorkflowOperationJournal,
  workflowOperationBaseId,
  workflowOperationDomainSpec,
} from '../src/workflow-operation.ts'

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
    const journal = new FailReceiptJournal()
    const base = workflowOperationBaseId('run-op', manifest.id, 'a', 0)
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
    expect(executed).toEqual(['a'])
    expect(journal.records.get(base)).toMatchObject({ status: 'started', attempt: 0 })

    journal.failComplete = false
    executed.length = 0
    operationIds.length = 0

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
    const oneStage: WorkflowManifest = { ...manifest, stages: [manifest.stages[0]!] }
    const first = await runWorkflow(oneStage, { input: 'x' }, async (_stage, _ctx, state) => {
      state['marker'] = 7
      return 'cached-output'
    }, {
      runId: 'run-cache',
      operationJournal: journal,
    })
    expect(first.stages[0]?.output).toBe('cached-output')
    expect(journal.records.get(base)).toMatchObject({
      status: 'completed',
      stateChanges: { set: { a: 'cached-output', marker: 7 }, delete: [] },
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

  it('replays optional completed-receipt fields and deletes stale state entries', async () => {
    const journal = new MemoryOperationJournal()
    const oneStage: WorkflowManifest = { ...manifest, id: 'receipt_defaults_v1', stages: [manifest.stages[0]!] }
    const base = workflowOperationBaseId('run-defaults', oneStage.id, 'a', 0)
    const handlers = new StageHandlerRegistry()
    const atoms = new AtomRegistry()
    handlers.register({
      name: 'probe',
      category: 'extract',
      execute: async ({ state }) => {
        delete state['obsolete']
        return { result: '[WORKFLOW_DEGRADED] cached output' }
      },
    })
    atoms.register({ name: 'probe', description: 'probe', category: 'extract', inputSchema: [], outputSchema: ['result'] })
    const options = {
      handlers,
      atoms,
      maxRetries: 0,
      ctx: {},
      runId: 'run-defaults',
      manifestId: oneStage.id,
      operationBaseId: base,
      operationJournal: journal,
    }
    await runStageOnce({ id: 'a', strategy: 'chain', description: 'a', atom: 'probe' }, { obsolete: 'old' }, options)
    const receipt = journal.records.get(base)!
    delete receipt.output
    delete receipt.retries
    receipt.revisionSignals = [{ gapId: 'gap-1', rationale: '需要复核' }]

    const state: Record<string, unknown> = { obsolete: 'old' }
    const replayed = await runStageOnce(
      { id: 'a', strategy: 'chain', description: 'a', atom: 'probe' },
      state,
      options,
    )
    expect(replayed).toMatchObject({
      output: '',
      retries: 0,
      degraded: true,
      revisionSignals: [{ gapId: 'gap-1', rationale: '需要复核' }],
    })
    expect(state).not.toHaveProperty('obsolete')
  })

  it('persists an outcome-unknown interruption with its stable operation run identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-workflow-operation-store-'))
    roots.push(root)
    const journal = new FailReceiptJournal()
    const base = workflowOperationBaseId('run-stored', manifest.id, 'a', 0)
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

  it('preserves model-port controls and stage context while adding invocation keys', async () => {
    const journal = new MemoryOperationJournal()
    const base = workflowOperationBaseId('run-provider', 'm', 's1', 0)
    const seen: Array<{ label: string; key: string | undefined }> = []
    type ModelPort = NonNullable<StageProvider['llm']>
    const port = (label: string): ModelPort => ({
      route: { provider: 'primary', model: 'base' },
      async *stream(request) {
        seen.push({ label, key: request.idempotencyKey })
        yield { type: 'done' }
      },
      bindSession: (sessionId) => {
        seen.push({ label: `bind:${sessionId}`, key: undefined })
        return port(`${label}/bound`)
      },
      withRoute: (route) => {
        seen.push({ label: `route:${route.model}`, key: undefined })
        return port(`${label}/routed`)
      },
    })
    let skillsStage: string | undefined
    const handlers = new StageHandlerRegistry()
    const atoms = new AtomRegistry()
    handlers.register({
      name: 'probe',
      category: 'extract',
      execute: async ({ provider }) => {
        skillsStage = 's1'
        const bound = provider!.llm!.bindSession!(SessionId('s1'))
        for await (const _event of bound.stream({ messages: [] })) { /* drain */ }
        const routed = provider!.llm!.withRoute!({ provider: 'fallback', model: 'next' })
        for await (const _event of routed.stream({ messages: [] })) { /* drain */ }
        provider!.writingSkillsForStage?.('s1')
        return { result: 'ok' }
      },
    })
    atoms.register({ name: 'probe', description: 'probe', category: 'extract', inputSchema: [], outputSchema: ['result'] })
    const provider: StageProvider = {
      caseId: 'case-1',
      llm: port('base'),
      writingSkillsForStage: stageId => pathFor(stageId),
    }
    const pathFor = (stageId: string): string => `skills:${stageId}`
    await runStageOnce(
      { id: 's1', strategy: 'chain', description: 'probe', atom: 'probe' },
      {},
      {
        handlers,
        atoms,
        maxRetries: 0,
        ctx: {},
        runId: 'run-provider',
        manifestId: 'm',
        operationBaseId: base,
        operationJournal: journal,
        provider,
      },
    )
    expect(seen).toEqual([
      { label: 'bind:s1', key: undefined },
      { label: 'base/bound', key: base },
      { label: 'route:next', key: undefined },
      { label: 'base/routed', key: base },
    ])
    expect(skillsStage).toBe('s1')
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
    const journal = new FailReceiptJournal()
    const runId = 'run-retry-key'
    const atomBase = workflowOperationBaseId(runId, retryManifest.id, 'atom', 0)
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
    const executor: StageExecutor = async (_stage, _ctx, _state, _signal, operation) => {
      executorKeys.push(operation === undefined ? undefined : {
        operationId: operation.operationId,
        idempotencyKey: operation.idempotencyKey,
      })
      return 'executor-result'
    }
    const provider: StageProvider = {
      callLLM: async (_prompt, opts) => {
        providerKeys.push(opts?.idempotencyKey)
        return 'ok'
      },
    }
    const unknown = await runWorkflow(retryManifest, {}, executor, {
      runId,
      handlers,
      atoms,
      operationJournal: journal,
      provider,
    })
    expect(unknown).toMatchObject({ completed: false, outcomeUnknown: { operationId: atomBase } })
    expect(providerKeys).toEqual([atomBase])
    expect(executorKeys).toEqual([])

    journal.failComplete = false
    providerKeys.length = 0
    const result = await runWorkflow(retryManifest, {}, executor, {
      runId,
      handlers,
      atoms,
      operationJournal: journal,
      resumeFrom: unknown,
      retryUnknownOperations: [atomBase],
      provider,
    })
    expect(result.completed).toBe(true)
    expect(providerKeys).toEqual([atomBase])
    expect(executorKeys).toEqual([{
      operationId: `${workflowOperationBaseId(runId, retryManifest.id, 'executor', 0)}:a0`,
      idempotencyKey: workflowOperationBaseId(runId, retryManifest.id, 'executor', 0),
    }])
    expect(journal.records.get(atomBase)).toMatchObject({ operationId: `${atomBase}:a1`, attempt: 1 })
  })

  it('returns an unknown outcome without retrying the external action when a receipt write fails', async () => {
    const journal = new FailReceiptJournal()
    const runId = 'receipt-failure'
    const oneStage: WorkflowManifest = {
      ...manifest,
      id: 'receipt_failure_v1',
      stages: [manifest.stages[0]!],
    }
    const base = workflowOperationBaseId(runId, oneStage.id, 'a', 0)
    const externalEffects: string[] = []
    const executorCalls: string[] = []
    const executor: StageExecutor = async (_stage, _ctx, _state, _signal, operation) => {
      if (operation === undefined) throw new Error('missing operation identity')
      const key = operation.idempotencyKey
      executorCalls.push(operation.operationId)
      if (!externalEffects.includes(key)) externalEffects.push(key)
      return 'external-result'
    }

    const first = await runWorkflow(oneStage, {}, executor, { runId, operationJournal: journal })
    expect(first).toMatchObject({ completed: false, outcomeUnknown: { operationId: base } })
    expect(executorCalls).toHaveLength(1)
    expect(externalEffects).toEqual([base])
    expect(journal.records.get(base)).toMatchObject({ status: 'started', attempt: 0 })

    const stopped = await runWorkflow(oneStage, {}, executor, { runId, operationJournal: journal })
    expect(stopped).toMatchObject({
      completed: false,
      outcomeUnknown: { operationId: base },
    })
    expect(executorCalls).toHaveLength(1)
    expect(externalEffects).toEqual([base])

    journal.failComplete = false
    const resumed = await runWorkflow(oneStage, {}, executor, {
      runId,
      operationJournal: journal,
      resumeFrom: stopped,
      retryUnknownOperations: [base],
    })
    expect(resumed.completed).toBe(true)
    expect(executorCalls).toHaveLength(2)
    expect(externalEffects).toEqual([base])
    expect(journal.records.get(base)).toMatchObject({ status: 'completed', attempt: 1 })
  })

  it('turns every stage outcome into outcomeUnknown when its receipt cannot be written', async () => {
    type FailureCase = {
      name: string
      maxRetries: number
      execute: (
        input: Parameters<StageHandler['execute']>[0],
        controller: AbortController,
      ) => ReturnType<StageHandler['execute']>
    }
    const cases: FailureCase[] = [
      {
        name: 'retryable handler diagnostic',
        maxRetries: 1,
        execute: async () => ({
          [DEGRADED_ERROR_KEY]: 'temporary failure',
          [DEGRADED_RETRYABLE_KEY]: true,
          out: 'ignored',
        }),
      },
      {
        name: 'terminal handler diagnostic',
        maxRetries: 0,
        execute: async () => ({ [DEGRADED_ERROR_KEY]: 'blocked', out: 'ignored' }),
      },
      {
        name: 'revision signals',
        maxRetries: 0,
        execute: async () => ({
          out: 'revise',
          [REVISION_SIGNALS_KEY]: [{ gapId: 'gap-1', rationale: 'needs evidence' }],
        }),
      },
      {
        name: 'retryable empty output',
        maxRetries: 1,
        execute: async () => ({}),
      },
      {
        name: 'final empty output',
        maxRetries: 0,
        execute: async () => ({}),
      },
      {
        name: 'explicit cancellation',
        maxRetries: 0,
        execute: async () => { throw new StageCancelledError('probe') },
      },
      {
        name: 'aborted signal',
        maxRetries: 0,
        execute: async (_input, controller) => {
          controller.abort()
          throw new Error('aborted while running')
        },
      },
      {
        name: 'approval interruption',
        maxRetries: 0,
        execute: async () => { throw new InterruptStageError('probe', 'wait for review') },
      },
      {
        name: 'setup-required error',
        maxRetries: 0,
        execute: async () => { throw Object.assign(new Error('setup required'), { code: 'setup_required' }) },
      },
      {
        name: 'exhausted thrown error',
        maxRetries: 0,
        execute: async () => { throw new Error('adapter failed') },
      },
      {
        name: 'retryable thrown error',
        maxRetries: 1,
        execute: async () => { throw new Error('adapter failed') },
      },
    ]

    for (const scenario of cases) {
      const journal = new FailReceiptJournal()
      const base = workflowOperationBaseId(`receipt-path-${scenario.name}`, 'm', 'probe', 0)
      const handlers = new StageHandlerRegistry()
      const atoms = new AtomRegistry()
      const controller = new AbortController()
      let calls = 0
      handlers.register({
        name: 'probe',
        category: 'extract',
        execute: async (input) => {
          calls += 1
          return scenario.execute(input, controller)
        },
      })
      atoms.register({ name: 'probe', description: 'probe', category: 'extract', inputSchema: [], outputSchema: ['out'] })

      const result = await runStageOnce(
        { id: 'probe', strategy: 'chain', description: 'probe', atom: 'probe' },
        {},
        {
          handlers,
          atoms,
          maxRetries: scenario.maxRetries,
          ctx: {},
          signal: controller.signal,
          runId: `receipt-path-${scenario.name}`,
          manifestId: 'm',
          operationBaseId: base,
          operationJournal: journal,
        },
      )
      expect(result.outcomeUnknown, scenario.name).toMatchObject({ operationId: base })
      expect(result.interrupted, scenario.name).toBeUndefined()
      expect(calls, scenario.name).toBe(1)
      expect(journal.records.get(base), scenario.name).toMatchObject({ status: 'started', attempt: 0 })
    }
  })

  it('refuses to replay a completed receipt for different stage inputs', async () => {
    const journal = new MemoryOperationJournal()
    const oneStage: WorkflowManifest = { ...manifest, id: 'digest_check_v1', stages: [manifest.stages[0]!] }
    const first = await runWorkflow(oneStage, { input: 'first' }, async () => 'recorded-result', {
      runId: 'run-digest',
      operationJournal: journal,
    })
    expect(first.completed).toBe(true)
    const calls: string[] = []

    await expect(runWorkflow(oneStage, { input: 'second' }, async () => {
      calls.push('executed')
      return 'fresh-result'
    }, {
      runId: 'run-digest',
      operationJournal: journal,
    })).rejects.toThrow(/different stage inputs/)
    expect(calls).toEqual([])
  })

  it('assigns an independent operation identity when journaled runs omit runId', async () => {
    const journal = new MemoryOperationJournal()
    const oneStage: WorkflowManifest = { ...manifest, id: 'implicit_run_id_v1', stages: [manifest.stages[0]!] }
    const results: string[] = []
    const executor = async () => {
      const output = `result-${String(results.length + 1)}`
      results.push(output)
      return output
    }

    const first = await runWorkflow(oneStage, { input: 'x' }, executor, { operationJournal: journal })
    const second = await runWorkflow(oneStage, { input: 'x' }, executor, { operationJournal: journal })

    expect(first.stages[0]?.output).toBe('result-1')
    expect(second.stages[0]?.output).toBe('result-2')
    const runIds = [...journal.records.values()].map(record => record.runId)
    expect(new Set(runIds).size).toBe(2)
    expect(runIds.every(id => id.startsWith('workflow-') && id !== oneStage.id)).toBe(true)
  })

  it('persists the generated operation run identity when a journaled run is interrupted', async () => {
    const journal = new FailReceiptJournal()
    const oneStage: WorkflowManifest = { ...manifest, id: 'implicit_interrupt_v1', stages: [manifest.stages[0]!] }
    const result = await runWorkflow(oneStage, {}, async () => 'done', { operationJournal: journal })
    expect(result.outcomeUnknown?.operationId).toBeDefined()
    const receipt = [...journal.records.values()][0]
    expect(result.recovery?.operationRunId).toBe(receipt?.runId)
    expect(receipt?.runId).toMatch(/^workflow-/)
  })

  it('uses the accumulated rewind count as the next operation epoch', async () => {
    const journal = new MemoryOperationJournal()
    const oneStage: WorkflowManifest = { ...manifest, id: 'rewind_epoch_v1', stages: [manifest.stages[0]!] }
    const operations: Array<string | undefined> = []
    const result = await runWorkflow(oneStage, {}, async (stage) => {
      operations.push(stage.id)
      return 'resumed'
    }, {
      runId: 'rewind-run',
      operationJournal: journal,
      resumeFrom: {
        manifestId: oneStage.id,
        caseType: oneStage.caseType,
        completed: false,
        stages: [],
        degradedSteps: [],
        summary: 'paused',
        interrupted: { stageId: 'a', message: 'paused', data: {} },
        recovery: { nextStageIndex: 0, state: {}, rewindCounts: { a: 1 }, pendingRevisions: [] },
      },
    })
    expect(result.completed).toBe(true)
    expect(operations).toEqual(['a'])
    expect(journal.records.has(workflowOperationBaseId('rewind-run', oneStage.id, 'a', 1))).toBe(true)
  })

  it('fails closed when a completed operation has no replayable state changes', async () => {
    const journal = new MemoryOperationJournal()
    const oneStage: WorkflowManifest = { ...manifest, id: 'missing_changes_v1', stages: [manifest.stages[0]!] }
    const base = workflowOperationBaseId('run-missing', oneStage.id, 'a', 0)
    await runWorkflow(oneStage, { input: 'x' }, async () => 'recorded', {
      runId: 'run-missing',
      operationJournal: journal,
    })
    delete journal.records.get(base)!.stateChanges

    await expect(runWorkflow(oneStage, { input: 'x' }, async () => 'must-not-run', {
      runId: 'run-missing',
      operationJournal: journal,
    })).rejects.toThrow(/no recorded state changes/)
  })

  it('keeps parallel operation receipts isolated from each other', async () => {
    const journal = new MemoryOperationJournal()
    const parallelManifest: WorkflowManifest = {
      ...manifest,
      id: 'parallel_receipts_v1',
      stages: [
        { id: 'a', strategy: 'chain', description: 'first', atom: 'probe' },
        { id: 'b', strategy: 'chain', description: 'second', atom: 'probe' },
      ],
    }
    const handlers = new StageHandlerRegistry()
    const atoms = new AtomRegistry()
    const firstStarted = Promise.withResolvers<undefined>()
    const releaseFirst = Promise.withResolvers<undefined>()
    let invocation = 0
    handlers.register({
      name: 'probe',
      category: 'extract',
      execute: async ({ state }) => {
        if (invocation++ === 0) {
          firstStarted.resolve(undefined)
          await releaseFirst.promise
          delete state['removeMe']
          state['shared'] = 'changed'
          return { out: 'A', only_a: 'a' }
        }
        await firstStarted.promise
        releaseFirst.resolve(undefined)
        return { out: 'B', only_b: 'b' }
      },
    })
    atoms.register({ name: 'probe', description: 'probe', category: 'extract', inputSchema: [], outputSchema: ['out'] })
    let completedState: Readonly<Record<string, unknown>> | undefined
    const result = await runWorkflow(parallelManifest, {
      input: 'x',
      shared: 'original',
      removeMe: 'old',
      untouched: 'same',
    }, undefined, {
      runId: 'parallel-run',
      operationJournal: journal,
      handlers,
      atoms,
      maxParallelStages: 2,
      onComplete: ({ state }) => {
        completedState = state
      },
    })
    expect(result.completed).toBe(true)
    expect(result.warnings).toBeUndefined()
    expect(completedState).toMatchObject({
      input: 'x',
      shared: 'changed',
      untouched: 'same',
      a: 'A',
      b: 'B',
      only_a: 'a',
      only_b: 'b',
    })
    expect(completedState).not.toHaveProperty('removeMe')
    const aBase = workflowOperationBaseId('parallel-run', parallelManifest.id, 'a', 0)
    const bBase = workflowOperationBaseId('parallel-run', parallelManifest.id, 'b', 0)
    expect(journal.records.get(aBase)?.stateChanges).toEqual({
      set: { shared: 'changed', a: 'A', only_a: 'a' },
      delete: ['removeMe'],
    })
    expect(journal.records.get(bBase)?.stateChanges).toEqual({
      set: { b: 'B', only_b: 'b' },
      delete: [],
    })
  })

  it('stops a parallel window at the first outcome-unknown stage', async () => {
    const journal = new FailReceiptJournal()
    const parallelManifest: WorkflowManifest = {
      ...manifest,
      id: 'parallel_unknown_v1',
      stages: [
        { id: 'a', strategy: 'chain', description: 'first', atom: 'probe' },
        { id: 'b', strategy: 'chain', description: 'second', atom: 'probe' },
      ],
    }
    const handlers = new StageHandlerRegistry()
    const atoms = new AtomRegistry()
    handlers.register({
      name: 'probe',
      category: 'extract',
      execute: async ({ state }) => ({ result: `done:${String(state['input'])}` }),
    })
    atoms.register({ name: 'probe', description: 'probe', category: 'extract', inputSchema: [], outputSchema: ['result'] })
    const result = await runWorkflow(parallelManifest, { input: 'x' }, undefined, {
      runId: 'parallel-unknown',
      operationJournal: journal,
      handlers,
      atoms,
      maxParallelStages: 2,
    })
    expect(result.completed).toBe(false)
    expect(result.interrupted).toMatchObject({
      stageId: 'a',
      data: { outcomeUnknown: true, operationId: workflowOperationBaseId('parallel-unknown', parallelManifest.id, 'a', 0) },
    })
    expect(result.outcomeUnknown?.stageId).toBe('a')
    expect(result.recovery?.nextStageIndex).toBe(0)
  })

  it('merges an undefined-to-null change from isolated parallel state', async () => {
    const handlers = new StageHandlerRegistry()
    const atoms = new AtomRegistry()
    let invocation = 0
    handlers.register({
      name: 'probe',
      category: 'extract',
      execute: async ({ state }) => {
        if (invocation++ === 0) state['nullable'] = null
        return { out: 'ok' }
      },
    })
    atoms.register({ name: 'probe', description: 'probe', category: 'extract', inputSchema: [], outputSchema: ['out'] })
    let completedState: Readonly<Record<string, unknown>> | undefined

    await runWorkflow({
      id: 'parallel_null_change_v1',
      name: 'parallel null change',
      caseType: 'review',
      stages: [
        { id: 'a', strategy: 'chain', description: 'first', atom: 'probe' },
        { id: 'b', strategy: 'chain', description: 'second', atom: 'probe' },
      ],
    }, { nullable: undefined }, undefined, {
      handlers,
      atoms,
      maxParallelStages: 2,
      onComplete: ({ state }) => {
        completedState = state
      },
    })

    expect(completedState).toHaveProperty('nullable', null)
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
