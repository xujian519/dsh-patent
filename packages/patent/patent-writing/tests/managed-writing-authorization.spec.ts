import { describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { OperationId } from '@deepseek-ai/dsh-patent-case'
import PatentWritingService from '../src/index.ts'
import { GUEST, invocationAs, setup, signal, useSpecLifecycle } from './managed-writing-support.ts'

useSpecLifecycle()

describe('PatentWritingService authorization and restrictions', () => {
  const policyDenied = {
    code: 'writing/operation-not-allowed',
    details: { patentCaseCode: 'POLICY_DENIED' },
  }

  async function expectPolicyDenied(promise: Promise<unknown>, ruleId: string): Promise<void> {
    const failure = await promise.catch((error: unknown) => error)
    expect(failure).toMatchObject(policyDenied)
    expect((failure as Error).message).toContain(ruleId)
  }
  it('checks read and write case authorization per call and rejects late calls after revocation', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('授权')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'authorized.md',
      documentType: 'other',
      content: '基准',
    })
    const guestContext = ctx.extend({ invocation: invocationAs(GUEST) })
    const guestWriting = guestContext.get('patentWriting') as PatentWritingService
    const scope = {
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      editorInstanceId: 'guest-editor',
    }
    const draft = { ...scope, editSequence: 1, content: '访客草稿' }
    const exportRequest = {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt' as const,
      relativePath: 'exports/guest.txt',
    }
    const denied = {
      code: 'writing/operation-not-allowed',
      details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
    }
    await expect(guestWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal()))
      .rejects.toMatchObject(denied)
    let allowWrite = false
    const dispose = ctx.patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'writing-test-guest'
      && request.matterId === seeder.matterId
      && (request.capability === 'read' || allowWrite))
    try {
      await expect(guestWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal()))
        .resolves.toMatchObject({ content: '基准', revisionId: seeded.revisionId })
      await expect(guestWriting.writeRecoveryDraft(seeder.matterId, draft, signal())).rejects.toMatchObject(denied)
      await expect(guestWriting.clearRecoveryDraft(seeder.matterId, scope, signal())).rejects.toMatchObject(denied)
      await expect(guestWriting.exportDocument(seeder.matterId, exportRequest, signal())).rejects.toMatchObject(denied)
      await expect(guestWriting.rebuildLocalIndex(seeder.matterId, signal())).rejects.toMatchObject(denied)
      allowWrite = true
      await expect(guestWriting.writeRecoveryDraft(seeder.matterId, draft, signal()))
        .resolves.toMatchObject({ status: 'applied', draft: { content: '访客草稿' } })
      await expect(guestWriting.exportDocument(seeder.matterId, exportRequest, signal()))
        .resolves.toMatchObject({ relativePath: 'exports/guest.txt' })
      await expect(guestWriting.rebuildLocalIndex(seeder.matterId, signal()))
        .resolves.toMatchObject({ matterId: seeder.matterId })
    } finally {
      dispose()
    }
    await expect(guestWriting.writeRecoveryDraft(seeder.matterId, draft, signal())).rejects.toMatchObject(denied)
    await expect(guestWriting.readRecoveryDraft(seeder.matterId, scope, signal())).rejects.toMatchObject(denied)
    await expect(guestWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal())).rejects.toMatchObject(denied)
  })

  it('rejects a staged candidate write when authorization is revoked after operation start', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('撤销')
    const guestContext = ctx.extend({ invocation: invocationAs(GUEST) })
    const guestWriting = guestContext.get('patentWriting') as PatentWritingService
    const dispose = ctx.patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'writing-test-guest' && request.matterId === seeder.matterId)
    const originalBegin = ctx.patentCase.beginOperation.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'beginOperation').mockImplementation(async (request) => {
      const started = await originalBegin(request)
      if ((request as { readonly action?: unknown }).action === 'writing.document.create') dispose()
      return started
    })
    const operationId = 'operation_00000000000000000000000000000080' as OperationId
    await expect(guestWriting.createDocumentCandidate(seeder.matterId, {
      operationId,
      projectId,
      relativePath: 'revoked.md',
      documentType: 'other',
      content: '不应登记',
    }, signal())).rejects.toMatchObject({
      code: 'writing/operation-not-allowed',
      details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
    })
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.candidates.find(candidate => candidate.operationId === operationId)).toBeUndefined()
  })

  it('evaluates restriction actions across reads, writes, exports, snapshots, and recovery drafts', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('限制')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'restricted.md',
      documentType: 'other',
      content: '受限正文',
    })
    const allowed = await seeder.seedDocument({
      projectId,
      relativePath: 'allowed.md',
      documentType: 'other',
      content: '允许正文',
    })
    await seeder.seedRestriction(1, [
      {
        ruleId: 'no-save-seeded',
        effect: 'deny',
        action: 'writing.document.save',
        selectors: { resourceIds: [seeded.resourceId] },
      },
      { ruleId: 'no-snapshot', effect: 'deny', action: 'writing.document.snapshot.create' },
      { ruleId: 'no-adopt', effect: 'deny', action: 'writing.document.adopt' },
      { ruleId: 'no-export', effect: 'deny', action: 'writing.document.export' },
      { ruleId: 'no-recovery-write', effect: 'deny', action: 'writing.recovery.write' },
      { ruleId: 'no-recovery-read', effect: 'deny', action: 'writing.recovery.read' },
      { ruleId: 'no-recovery-clear', effect: 'deny', action: 'writing.recovery.clear' },
    ])
    await expectPolicyDenied(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000081' as OperationId,
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      content: '禁止保存',
    }, signal()), 'no-save-seeded')
    await expect(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000082' as OperationId,
      resourceId: allowed.resourceId,
      baseRevisionId: allowed.revisionId,
      content: '允许保存',
    }, signal())).resolves.toMatchObject({ status: 'recorded', resourceId: allowed.resourceId })
    await expect(ctx.patentWriting.renameDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000083' as OperationId,
      resourceId: allowed.resourceId,
      baseRevisionId: allowed.revisionId,
      relativePath: 'renamed.md',
    }, signal())).resolves.toMatchObject({ status: 'recorded' })
    await expectPolicyDenied(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000084' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: null,
      name: '禁止快照',
    }, signal()), 'no-snapshot')
    const candidate = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000085' as OperationId,
      projectId,
      relativePath: 'candidate-for-adopt.md',
      documentType: 'other',
      content: '待采纳',
    }, signal())
    await expectPolicyDenied(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000086' as OperationId,
      candidateId: candidate.candidateId,
    }, signal()), 'no-adopt')
    await expectPolicyDenied(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'exports/blocked.txt',
    }, signal()), 'no-export')
    const scope = {
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      editorInstanceId: 'restricted-editor',
    }
    await expectPolicyDenied(ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      editSequence: 1,
      content: '禁止恢复稿',
    }, signal()), 'no-recovery-write')
    await expectPolicyDenied(ctx.patentWriting.readRecoveryDraft(seeder.matterId, scope, signal()), 'no-recovery-read')
    await expectPolicyDenied(ctx.patentWriting.clearRecoveryDraft(seeder.matterId, scope, signal()), 'no-recovery-clear')
    await seeder.seedRestriction(2, [{ ruleId: 'deny-all', effect: 'deny', action: '*' }])
    await expectPolicyDenied(ctx.patentWriting.openCase(seeder.matterId, signal()), 'deny-all')
    await expect(ctx.patentWriting.listDocuments(seeder.matterId, projectId, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.listMaterials(seeder.matterId, signal())).rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.analyzeDocument(seeder.matterId, seeded.resourceId, null, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.listDocumentVersions(seeder.matterId, seeded.resourceId, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.listDocumentSnapshots(seeder.matterId, seeded.resourceId, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.extractDocxDocument(seeder.matterId, seeded.resourceId, null, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.readLocalIndex(seeder.matterId, signal())).rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.rebuildLocalIndex(seeder.matterId, signal())).rejects.toMatchObject(policyDenied)
  })

  it('fails closed when a restriction selector lacks request attributes', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('阻断')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'blocked.md',
      documentType: 'other',
      content: '正文',
    })
    await seeder.seedRestriction(1, [{
      ruleId: 'needs-purpose',
      effect: 'deny',
      action: 'writing.document.read',
      selectors: { purposes: ['analysis'] },
    }])
    await expectPolicyDenied(
      ctx.patentWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal()),
      'purposes',
    )
  })

  it('rejects a staged candidate after restriction generation advances and keeps retries rejected', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('失效')
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000090' as OperationId,
      projectId,
      relativePath: 'stale.md',
      documentType: 'other',
      content: '旧代次候选',
    }, signal())
    await seeder.seedRestriction(1)
    const adoptOperationId = 'operation_00000000000000000000000000000091' as OperationId
    const request = { operationId: adoptOperationId, candidateId: created.candidateId }
    const first = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, request, signal())
      .catch((error: unknown) => error)
    expect(first).toMatchObject({
      code: 'writing/revision-stale',
    })
    expect((first as Error).message).toContain('旧的内容限制代次')
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, request, signal()))
      .rejects.toMatchObject({ code: 'writing/revision-stale' })
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.records.some(state =>
      state.status === 'valid'
      && state.record.kind === 'case.commit'
      && state.record.body.operationId === adoptOperationId)).toBe(false)
  })

  it('rejects a late commit when restriction generation changes before publication', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('迟到')
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000092' as OperationId,
      projectId,
      relativePath: 'late.md',
      documentType: 'other',
      content: '迟到提交',
    }, signal())
    const originalReadObject = ctx.patentCase.readCaseObject.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'readCaseObject').mockImplementationOnce(async (...args) => {
      const result = await originalReadObject(...args)
      await seeder.seedRestriction(1)
      return result
    })
    const adoptOperationId = 'operation_00000000000000000000000000000093' as OperationId
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: adoptOperationId,
      candidateId: created.candidateId,
    }, signal())).rejects.toMatchObject({
      code: 'writing/restriction-changed',
      details: { patentCaseCode: 'RESTRICTION_CHANGED' },
    })
    vi.restoreAllMocks()
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.records.some(state =>
      state.status === 'valid'
      && state.record.kind === 'case.commit'
      && state.record.body.operationId === adoptOperationId)).toBe(false)
  })

  it('rechecks write authorization inside a queued recovery write before side effects', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('排队授权')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'queued-authorization.md',
      documentType: 'other',
      content: '基准',
    })
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_000000000000000000000000000000a0' as OperationId,
      projectId,
      relativePath: 'queued-adopt.md',
      documentType: 'other',
      content: '采纳',
    }, signal())
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let entered!: () => void
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve })
    const originalReadObject = ctx.patentCase.readCaseObject.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'readCaseObject').mockImplementationOnce(async (...args) => {
      entered()
      await gate
      return originalReadObject(...args)
    })
    const adopting = ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_000000000000000000000000000000a1' as OperationId,
      candidateId: created.candidateId,
    }, signal())
    await enteredPromise
    let allowWrite = true
    let writeChecked!: () => void
    const writeCheckedPromise = new Promise<void>((resolve) => { writeChecked = resolve })
    const dispose = ctx.patentCase.registerAccessAuthorizer((request) => {
      if (request.principal.kind !== 'writing-test-guest' || request.matterId !== seeder.matterId) return false
      if (request.capability === 'write') {
        writeChecked()
        return allowWrite
      }
      return request.capability === 'read'
    })
    try {
      const guestContext = ctx.extend({ invocation: invocationAs(GUEST) })
      const guestWriting = guestContext.get('patentWriting') as PatentWritingService
      const scope = {
        resourceId: seeded.resourceId,
        baseRevisionId: seeded.revisionId,
        editorInstanceId: 'queued-auth',
      }
      const queued = guestWriting.writeRecoveryDraft(seeder.matterId, {
        ...scope,
        editSequence: 1,
        content: '排队期间撤销写权限',
      }, signal())
      await writeCheckedPromise
      allowWrite = false
      release()
      await adopting
      await expect(queued).rejects.toMatchObject({
        code: 'writing/operation-not-allowed',
        details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
      })
      await expect(ctx.patentWriting.readRecoveryDraft(seeder.matterId, scope, signal())).resolves.toBeNull()
    } finally {
      release()
      dispose()
    }
  })

  it('rechecks write authorization after loading a document for export', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('导出撤销')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'export-revocation.md',
      documentType: 'other',
      content: '导出正文',
    })
    let allowWrite = true
    const dispose = ctx.patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'writing-test-guest'
      && request.matterId === seeder.matterId
      && (request.capability === 'read' || allowWrite))
    try {
      const guestContext = ctx.extend({ invocation: invocationAs(GUEST) })
      const guestWriting = guestContext.get('patentWriting') as PatentWritingService
      const originalReadRevision = ctx.patentCase.readCaseRevision.bind(ctx.patentCase)
      vi.spyOn(ctx.patentCase, 'readCaseRevision').mockImplementationOnce(async (...args) => {
        const result = await originalReadRevision(...args)
        allowWrite = false
        return result
      })
      await expect(guestWriting.exportDocument(seeder.matterId, {
        resourceId: seeded.resourceId,
        revisionId: null,
        format: 'txt',
        relativePath: 'exports/revoked.txt',
      }, signal())).rejects.toMatchObject({
        code: 'writing/operation-not-allowed',
        details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
      })
      expect(existsSync(join(seeder.workspace, 'exports', 'revoked.txt'))).toBe(false)
    } finally {
      dispose()
    }
  })

  it('re-evaluates restrictions immediately before exporting', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('导出限制')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'export-restriction.md',
      documentType: 'other',
      content: '导出正文',
    })
    const originalReadRevision = ctx.patentCase.readCaseRevision.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'readCaseRevision').mockImplementationOnce(async (...args) => {
      const result = await originalReadRevision(...args)
      await seeder.seedRestriction(1, [{
        ruleId: 'late-export',
        effect: 'deny',
        action: 'writing.document.export',
      }])
      return result
    })
    await expectPolicyDenied(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'exports/late-blocked.txt',
    }, signal()), 'late-export')
    expect(existsSync(join(seeder.workspace, 'exports', 'late-blocked.txt'))).toBe(false)
  })
})
