import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Digest, MatterId, ProjectId } from '@deepseek-ai/dsh-patent-case/protocol'
import { canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import type { ValidationBody } from '@deepseek-ai/dsh-patent-case/protocol'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import {
  MANAGED_LAW_VERIFY_VALIDATION,
  MANAGED_RULE_CHECK_VALIDATION,
  textGateInputRef,
} from '@deepseek-ai/dsh-patent-case-tools'
import type { CaseToolScope, CaseValidationView } from '@deepseek-ai/dsh-patent-case-tools'
import { filingTextsFromDraft } from '@deepseek-ai/dsh-patent-filing'
import {
  assertManagedFilingInputChecks,
  checkManagedFilingReturnGate,
  managedFilingInputRequirements,
} from '../src/managed-gate.ts'

function digest(seed: string): Digest {
  return `sha256:${seed.repeat(64)}` as Digest
}

function draft(): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-22',
    },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles: [],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

function view(body: ValidationBody, index: number): CaseValidationView {
  return {
    recordId: canonicalDigest(body),
    createdAt: `2026-12-22T00:00:0${String(index)}.000Z`,
    body,
  }
}

function validValidation(
  requirement: typeof MANAGED_RULE_CHECK_VALIDATION | typeof MANAGED_LAW_VERIFY_VALIDATION,
  textRef: string,
  index: number,
  overrides: Partial<ValidationBody> = {},
): CaseValidationView {
  return view({
    validationId: `validation_${String(index).repeat(32)}`,
    ...requirement,
    inputRefs: [textRef],
    outputDigests: [],
    outcome: 'passed',
    conditions: [],
    restrictionGeneration: 0,
    ...overrides,
  }, index)
}

function scopeWith(views: readonly CaseValidationView[]): Pick<CaseToolScope, 'restrictionGeneration' | 'readGateValidations'> {
  return {
    restrictionGeneration: 0,
    async readGateValidations() {
      return views
    },
  }
}

async function gateFailure(
  scope: Pick<CaseToolScope, 'restrictionGeneration' | 'readGateValidations'>,
  input: SpecDraft,
): Promise<{ readonly code?: string | undefined; readonly message: string }> {
  try {
    await assertManagedFilingInputChecks(scope, input)
  } catch (error: unknown) {
    if (error instanceof Error) {
      return {
        message: error.message,
        ...('code' in error && typeof error.code === 'string' ? { code: error.code } : {}),
      }
    }
    throw error
  }
  throw new Error('expected gate failure')
}

async function rejection(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation
  } catch (error: unknown) {
    return error
  }
  throw new Error('expected rejection')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

describe('managed filing input gate', () => {
  const filingScopeRef = textGateInputRef('scope', 'patent-drafting')

  it('binds rule and law requirements to the exact filing text projection and drafting scope', () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    expect(managedFilingInputRequirements(input)).toEqual([
      { ...MANAGED_RULE_CHECK_VALIDATION, inputRefs: [textRef, filingScopeRef] },
      { ...MANAGED_LAW_VERIFY_VALIDATION, inputRefs: [textRef] },
    ])
    expect(textRef).toMatch(/^text:sha256:[0-9a-f]{64}$/u)
    expect(filingScopeRef).toMatch(/^scope:sha256:[0-9a-f]{64}$/u)
  })

  it('passes when both current validations cover the draft text and a full rule scope', async () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    await expect(assertManagedFilingInputChecks(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, filingScopeRef],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )).resolves.toBeUndefined()
    await expect(assertManagedFilingInputChecks(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, textGateInputRef('scope', 'patent-full'), filingScopeRef],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )).resolves.toBeUndefined()
  })

  it('rejects a default-scope rule_check record that covers only general compliance rules', async () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    const defaultScope = await gateFailure(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, textGateInputRef('scope', 'patent')],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )
    expect(defaultScope).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(defaultScope.message).toContain('rule_check 记录已失效')
    expect(defaultScope.message).toContain('input-refs')
  })

  it('rejects a not-assessed rule_check record with unassessed dual-input conditions', async () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    const unassessed = await gateFailure(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, textGateInputRef('scope', 'patent-full'), filingScopeRef],
          outcome: 'not_assessed',
          conditions: ['dual-input-unassessed'],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )
    expect(unassessed).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(unassessed.message).toContain('outcome')
    expect(unassessed.message).toContain('conditions')
  })

  it('reports missing and stale checks for the current draft', async () => {
    const input = draft()
    const textRef = textGateInputRef('text', filingTextsFromDraft(input).text)
    const missing = await gateFailure(scopeWith([]), input)
    expect(missing).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(missing.message).toContain('缺少 rule_check')
    const staleLaw = await gateFailure(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, filingScopeRef],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2, {
          inputRefs: [textGateInputRef('text', '旧稿')],
        }),
      ]),
      input,
    )
    expect(staleLaw).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(staleLaw.message).toContain('law_verify 记录已失效')
    const failed = await gateFailure(
      scopeWith([
        validValidation(MANAGED_RULE_CHECK_VALIDATION, textRef, 1, {
          inputRefs: [textRef, filingScopeRef],
          outcome: 'failed',
          conditions: [],
        }),
        validValidation(MANAGED_LAW_VERIFY_VALIDATION, textRef, 2),
      ]),
      input,
    )
    expect(failed).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(failed.message).toContain('outcome')
    const unknown = await gateFailure(
      scopeWith([
        { recordId: digest('1'), createdAt: '2026-12-22T00:00:01.000Z', body: {
          validationId: `validation_${'9'.repeat(32)}`,
          capability: 'patent.unknown',
          implementationVersion: '1.0.0',
          ruleVersion: 'rules-1',
          inputRefs: [textRef],
          outputDigests: [],
          outcome: 'passed',
          conditions: [],
          restrictionGeneration: 0,
        } },
      ]),
      input,
    )
    expect(unknown).toMatchObject({ code: 'DEPENDENCY_STALE' })
  })
})

describe('managed filing figure-return gate', () => {
  const matterId = brandString<MatterId>(`matter_${'1'.repeat(32)}`)
  const projectId = brandString<ProjectId>(`project_${'2'.repeat(32)}`)
  const ref = (seed: string) => ({
    resourceId: brandString<never>(`resource_${seed.repeat(32)}`),
    revisionId: brandString<never>(`revision_${seed.repeat(32)}`),
    snapshotDigest: `sha256:${seed.repeat(64)}`,
  })
  const baseDrafts = {
    claimsDraft: ref('1'),
    specificationDraft: ref('2'),
    abstractDraft: ref('3'),
  }
  const returnBody = {
    schemaVersion: 1,
    returnId: `return_${'f'.repeat(32)}`,
    handoffId: `handoff_${'e'.repeat(32)}`,
    matterId,
    projectId,
    baseProjection: ref('4'),
    returnProjection: ref('4'),
    baseDrafts,
    returnedDrafts: baseDrafts,
    changes: [],
    requiresDraftReview: true,
    draftStale: false,
    operationId: `operation_${'a'.repeat(32)}`,
    returnedAt: '2026-12-21T08:00:00.000Z',
    returnedBy: `actor_${'b'.repeat(32)}`,
    requestDigest: `sha256:${'c'.repeat(64)}`,
  }
  const projection = {
    records: [{
      id: `sha256:${'9'.repeat(64)}`,
      kind: 'patent.figure.return',
      status: 'valid' as const,
      record: {
        schemaVersion: 1,
        kind: 'patent.figure.return',
        createdAt: '2026-12-21T08:00:00.000Z',
        producer: { kind: 'host', id: 'host', version: '1', actorName: '测试' },
        body: returnBody,
      },
    }],
    resources: [
      ['patent.application.claims', ref('1')],
      ['patent.application.specification', ref('2')],
      ['patent.application.abstract', ref('3')],
      ['patent.figure.workbench', ref('4')],
      ['patent.filing.draft', ref('5')],
    ].map(([domainType, resource]) => ({
      resourceId: (resource as ReturnType<typeof ref>).resourceId,
      domainType,
      scope: 'project' as const,
      projectId,
      heads: [{
        revisionId: (resource as ReturnType<typeof ref>).revisionId,
        snapshotDigest: (resource as ReturnType<typeof ref>).snapshotDigest,
        status: 'available' as const,
      }],
      requiresResolution: false,
    })),
    restrictionGeneration: 0,
  }
  const scope = {
    matterId,
    projectId,
    workspaceRoot: '/workspace',
    restrictionGeneration: 0,
    baseRevisions: [{
      resourceId: ref('5').resourceId,
      revisionId: ref('5').revisionId,
    }],
  }

  function contextWithProjection(value: unknown): Context {
    const ctx = new Context()
    ctx.provide('patentCase', { readCaseProjection: async () => value } as never)
    return ctx
  }

  it('blocks formal composition on a stale/required draft review and warns on review composition', async () => {
    const ctx = contextWithProjection(projection)
    await expect(checkManagedFilingReturnGate(ctx, scope, 'formal')).rejects.toMatchObject({
      code: 'DRAFT_STALE',
    })
    const review = await checkManagedFilingReturnGate(ctx, scope, 'review')
    expect(review.warnings?.[0]).toContain('图面返回联合校验警告')
    expect(review.inputRefs).toContain(`patent.figure.return:${returnBody.returnId}:sha256:${'9'.repeat(64)}`)
    expect(review.inputRefs?.some(ref => ref.startsWith('patent.figure.projection:'))).toBe(true)
  })

  it('allows composition when the latest return has no blockers and binds its input refs', async () => {
    const allowed = structuredClone(projection)
    allowed.records[0]!.record.body.requiresDraftReview = false
    const result = await checkManagedFilingReturnGate(contextWithProjection(allowed), scope, 'formal')
    expect(result.warnings).toEqual([])
    expect(result.inputRefs).toContain(`patent.figure.return:${returnBody.returnId}:sha256:${'9'.repeat(64)}`)
  })

  it('fails closed when current application draft resources cannot be determined', async () => {
    const missingDraft = structuredClone(projection)
    missingDraft.resources = missingDraft.resources.filter(resource => resource.domainType !== 'patent.application.abstract')
    await expect(checkManagedFilingReturnGate(contextWithProjection(missingDraft), scope, 'review'))
      .rejects.toMatchObject({ code: 'DEPENDENCY_STALE' })
  })

  it('resolves the project from the latest return when the managed filling scope has no project id', async () => {
    const allowed = structuredClone(projection)
    allowed.records[0]!.record.body.requiresDraftReview = false
    const result = await checkManagedFilingReturnGate(
      contextWithProjection(allowed),
      { ...scope, projectId: null },
      'formal',
    )
    expect(result.warnings).toEqual([])
    expect(result.inputRefs).toContain(`patent.figure.return:${returnBody.returnId}:sha256:${'9'.repeat(64)}`)
  })

  it('rejects a locked filing draft revision that is not the current head for formal composition', async () => {
    const allowed = structuredClone(projection)
    allowed.records[0]!.record.body.requiresDraftReview = false
    const staleScope = {
      ...scope,
      baseRevisions: [{ resourceId: ref('5').resourceId, revisionId: ref('6').revisionId }],
    }
    await expect(checkManagedFilingReturnGate(contextWithProjection(allowed), staleScope, 'formal'))
      .rejects.toMatchObject({ code: 'REVISION_STALE' })
    const review = await checkManagedFilingReturnGate(contextWithProjection(allowed), staleScope, 'review')
    expect(review.warnings?.[0]).toContain('不是当前头部版本')
  })

  it('fails closed when the patent-case service is unavailable', async () => {
    await expect(checkManagedFilingReturnGate(new Context(), scope, 'review'))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })

  function updatedDraftProjection(options: { readonly order: 'filing-after' | 'filing-before' | 'missing-commits' }) {
    const updated = structuredClone(projection)
    updated.records[0]!.record.body.requiresDraftReview = false
    updated.records[0]!.record.body.draftStale = true
    const updatedRefs: { resourceId: unknown; revisionId: unknown; snapshotDigest: string }[] = []
    for (const resource of updated.resources) {
      let seed: string | undefined
      if (resource.domainType === 'patent.application.claims') seed = 'a'
      else if (resource.domainType === 'patent.application.specification') seed = 'b'
      else if (resource.domainType === 'patent.application.abstract') seed = 'c'
      if (seed === undefined) continue
      const next = {
        resourceId: resource.resourceId,
        revisionId: brandString<never>(`revision_${seed.repeat(32)}`),
        snapshotDigest: `sha256:${seed.repeat(64)}`,
      }
      resource.heads = [{
        revisionId: next.revisionId,
        snapshotDigest: next.snapshotDigest,
        status: 'available',
      }]
      updatedRefs.push(next)
    }
    if (options.order !== 'missing-commits') {
      const filingCommitId = `sha256:${'7'.repeat(64)}`
      const applicationCommitId = `sha256:${'8'.repeat(64)}`
      const commit = (id: string, parents: readonly string[], revisions: readonly { resourceId: unknown; revisionId: unknown }[]) => ({
        id,
        kind: 'case.commit',
        status: 'valid' as const,
        record: {
          schemaVersion: 1,
          kind: 'case.commit',
          createdAt: '2026-12-22T00:00:00.000Z',
          producer: { kind: 'host', id: 'host', version: '1', actorName: '测试' },
          body: {
            operationId: `operation_${id.slice(7, 39)}`,
            parentCommitIds: parents,
            revisions,
            recordRefs: [],
            restrictionGeneration: 0,
          },
        },
      })
      const filingRevision = [{
        resourceId: ref('5').resourceId,
        revisionId: ref('5').revisionId,
      }]
      const applicationRevisions = updatedRefs.map(item => ({
        resourceId: item.resourceId,
        revisionId: item.revisionId,
      }))
      if (options.order === 'filing-after') {
        updated.records.push(
          commit(applicationCommitId, [], applicationRevisions) as never,
          commit(filingCommitId, [applicationCommitId], filingRevision) as never,
        )
      } else {
        updated.records.push(
          commit(filingCommitId, [], filingRevision) as never,
          commit(applicationCommitId, [filingCommitId], applicationRevisions) as never,
        )
      }
    }
    return updated
  }

  it('fails closed when multiple projects exist and the managed filing scope has no project id', async () => {
    const multi = structuredClone(projection)
    multi.resources.push({
      resourceId: ref('d').resourceId,
      domainType: 'patent.application.claims',
      scope: 'project' as const,
      projectId: brandString<ProjectId>(`project_${'3'.repeat(32)}`),
      heads: [{
        revisionId: ref('d').revisionId,
        snapshotDigest: ref('d').snapshotDigest,
        status: 'available' as const,
      }],
      requiresResolution: false,
    })
    await expect(checkManagedFilingReturnGate(
      contextWithProjection(multi),
      { ...scope, projectId: null },
      'review',
    )).rejects.toMatchObject({ code: 'DEPENDENCY_STALE' })
  })

  it('requires the filing draft to be re-saved after required application draft updates', async () => {
    const clean = updatedDraftProjection({ order: 'filing-after' })
    const passed = await checkManagedFilingReturnGate(contextWithProjection(clean), scope, 'formal', draft())
    expect(passed.warnings).toEqual([])
    expect(passed.inputRefs?.some(item => item.startsWith('patent.filing.draft:resource_'))).toBe(true)
    expect(passed.inputRefs?.some(item => item.startsWith('patent.filing.draft.content:sha256:'))).toBe(true)

    const stale = updatedDraftProjection({ order: 'filing-before' })
    await expect(checkManagedFilingReturnGate(contextWithProjection(stale), scope, 'formal', draft()))
      .rejects.toMatchObject({ code: 'DRAFT_STALE' })
    const reviewed = await checkManagedFilingReturnGate(contextWithProjection(stale), scope, 'review', draft())
    expect(reviewed.warnings?.[0]).toContain('重新保存专利成文草案')

    const unbound = updatedDraftProjection({ order: 'missing-commits' })
    await expect(checkManagedFilingReturnGate(contextWithProjection(unbound), scope, 'formal', draft()))
      .rejects.toMatchObject({ code: 'DRAFT_STALE' })
  })

  it('orders return records by parsed time rather than timezone string order', async () => {
    const first = structuredClone(projection)
    const firstBody = first.records[0]!.record.body
    firstBody.returnedAt = '2026-12-21T10:00:00+08:00'
    firstBody.requiresDraftReview = true
    const second = structuredClone(first)
    const secondBody = second.records[0]!.record.body
    secondBody.returnId = `return_${'e'.repeat(32)}`
    secondBody.returnedAt = '2026-12-21T03:00:00.000Z'
    secondBody.requiresDraftReview = false
    second.records[0]!.id = `sha256:${'8'.repeat(64)}`
    const both = { ...first, records: [...first.records, ...second.records] }
    const result = await checkManagedFilingReturnGate(contextWithProjection(both), scope, 'formal')
    expect(result.warnings).toEqual([])
    expect(result.inputRefs).toContain(`patent.figure.return:${secondBody.returnId}:sha256:${'8'.repeat(64)}`)
  })

  it('fails closed when a return record body is invalid or throws a non-Error value', async () => {
    const invalid = structuredClone(projection)
    ;(invalid.records[0]!.record as { body: unknown }).body = {}
    const invalidError = await rejection(checkManagedFilingReturnGate(contextWithProjection(invalid), scope, 'review'))
    expect(invalidError).toMatchObject({ code: 'RECORD_INVALID' })
    expect(errorMessage(invalidError)).toContain('无效')

    const throwing = structuredClone(projection)
    ;(throwing.records[0]!.record as { body: unknown }).body = {
      get schemaVersion(): never { throw 'raw validation failure' },
    }
    const throwingError = await rejection(checkManagedFilingReturnGate(contextWithProjection(throwing), scope, 'review'))
    expect(throwingError).toMatchObject({ code: 'RECORD_INVALID' })
    expect(errorMessage(throwingError)).toContain('raw validation failure')
  })

  it('ignores return records for another matter or project and returns no gate when none apply', async () => {
    const otherMatter = structuredClone(projection)
    otherMatter.records[0]!.record.body.matterId = brandString<MatterId>(`matter_${'9'.repeat(32)}`)
    await expect(checkManagedFilingReturnGate(contextWithProjection(otherMatter), scope, 'review'))
      .resolves.toEqual({ warnings: [], inputRefs: [] })

    const otherProject = structuredClone(projection)
    otherProject.records[0]!.record.body.projectId = brandString<ProjectId>(`project_${'3'.repeat(32)}`)
    await expect(checkManagedFilingReturnGate(contextWithProjection(otherProject), scope, 'review'))
      .resolves.toEqual({ warnings: [], inputRefs: [] })

    const noReturns = { ...structuredClone(projection), records: [] }
    await expect(checkManagedFilingReturnGate(contextWithProjection(noReturns), scope, 'review'))
      .resolves.toEqual({ warnings: [], inputRefs: [] })
  })

  it('rejects ambiguous return projects and returns that belong to another project resource', async () => {
    const multiReturns = structuredClone(projection)
    const secondReturn = structuredClone(multiReturns.records[0]!)
    secondReturn.id = `sha256:${'8'.repeat(64)}`
    secondReturn.record.body.returnId = `return_${'e'.repeat(32)}`
    secondReturn.record.body.projectId = brandString<ProjectId>(`project_${'3'.repeat(32)}`)
    secondReturn.record.body.returnedAt = '2026-12-21T09:00:00.000Z'
    multiReturns.records.push(secondReturn)
    const multiError = await rejection(checkManagedFilingReturnGate(
      contextWithProjection(multiReturns),
      { ...scope, projectId: null },
      'review',
    ))
    expect(multiError).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(errorMessage(multiError)).toContain('多个项目的图面返回记录')

    const otherResource = structuredClone(projection)
    for (const resource of otherResource.resources) {
      resource.projectId = brandString<ProjectId>(`project_${'3'.repeat(32)}`)
    }
    const otherResourceError = await rejection(checkManagedFilingReturnGate(
      contextWithProjection(otherResource),
      { ...scope, projectId: null },
      'review',
    ))
    expect(otherResourceError).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(errorMessage(otherResourceError)).toContain('另一项目')

    const sharedResource = structuredClone(projection)
    sharedResource.resources.push({
      resourceId: ref('d').resourceId,
      domainType: 'patent.test.shared',
      scope: 'shared' as never,
      heads: [],
      requiresResolution: false,
    } as never)
    const sharedResult = await checkManagedFilingReturnGate(
      contextWithProjection(sharedResource),
      { ...scope, projectId: null },
      'review',
    )
    expect(sharedResult.inputRefs).toContain(`patent.figure.return:${returnBody.returnId}:sha256:${'9'.repeat(64)}`)
  })

  it('breaks ties between equal return timestamps by record id', async () => {
    const tie = structuredClone(projection)
    tie.records[0]!.record.body.requiresDraftReview = false
    const other = structuredClone(tie.records[0]!)
    other.id = `sha256:${'8'.repeat(64)}`
    other.record.body.returnId = `return_${'e'.repeat(32)}`
    other.record.body.returnedAt = tie.records[0]!.record.body.returnedAt
    tie.records.push(other)
    const result = await checkManagedFilingReturnGate(contextWithProjection(tie), scope, 'formal')
    expect(result.warnings).toEqual([])
    expect(result.inputRefs).toContain(`patent.figure.return:${returnBody.returnId}:sha256:${'9'.repeat(64)}`)
  })

  it('reports base revision problems and omits filing draft input refs when the base is unusable', async () => {
    const allowed = structuredClone(projection)
    allowed.records[0]!.record.body.requiresDraftReview = false

    const noBase = await checkManagedFilingReturnGate(
      contextWithProjection(allowed),
      { ...scope, baseRevisions: [] },
      'review',
    )
    expect(noBase.warnings?.[0]).toContain('必须且只能包含一个草案资源版本')
    expect(noBase.inputRefs?.some(item => item.startsWith('patent.filing.draft'))).toBe(false)

    const uncommitted = await checkManagedFilingReturnGate(
      contextWithProjection(allowed),
      { ...scope, baseRevisions: [{ resourceId: ref('5').resourceId, revisionId: null }] },
      'review',
    )
    expect(uncommitted.warnings?.[0]).toContain('尚未提交')

    const missingResource = await checkManagedFilingReturnGate(
      contextWithProjection(allowed),
      { ...scope, baseRevisions: [{ resourceId: ref('6').resourceId, revisionId: ref('6').revisionId }] },
      'review',
    )
    expect(missingResource.warnings?.[0]).toContain('不在当前案件投影中')

    const noHead = structuredClone(allowed)
    const filingResource = noHead.resources.find(resource => resource.domainType === 'patent.filing.draft')
    if (filingResource === undefined) throw new Error('fixture missing filing draft resource')
    filingResource.heads = []
    const noHeadResult = await checkManagedFilingReturnGate(contextWithProjection(noHead), scope, 'review')
    expect(noHeadResult.warnings?.[0]).toContain('存在 0 个当前版本')
  })

  it('fails closed on duplicate or unavailable draft heads and missing or duplicate workbench projections', async () => {
    const duplicateDraftHead = structuredClone(projection)
    const abstractResource = duplicateDraftHead.resources.find(
      resource => resource.domainType === 'patent.application.abstract',
    )
    if (abstractResource === undefined) throw new Error('fixture missing abstract resource')
    abstractResource.heads = [abstractResource.heads[0]!, abstractResource.heads[0]!]
    const duplicateDraftError = await rejection(
      checkManagedFilingReturnGate(contextWithProjection(duplicateDraftHead), scope, 'review'),
    )
    expect(duplicateDraftError).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(errorMessage(duplicateDraftError)).toContain('申请稿 abstract 资源存在 2 个当前版本')

    const waitingDraftHead = structuredClone(projection)
    const waitingAbstract = waitingDraftHead.resources.find(
      resource => resource.domainType === 'patent.application.abstract',
    )
    if (waitingAbstract === undefined) throw new Error('fixture missing abstract resource')
    waitingAbstract.heads[0] = { ...waitingAbstract.heads[0]!, status: 'waiting' as never }
    const waitingDraftError = await rejection(
      checkManagedFilingReturnGate(contextWithProjection(waitingDraftHead), scope, 'review'),
    )
    expect(waitingDraftError).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(errorMessage(waitingDraftError)).toContain('内容状态为 waiting')

    const noWorkbench = structuredClone(projection)
    noWorkbench.records[0]!.record.body.requiresDraftReview = false
    noWorkbench.resources = noWorkbench.resources.filter(
      resource => resource.domainType !== 'patent.figure.workbench',
    )
    const withoutProjection = await checkManagedFilingReturnGate(
      contextWithProjection(noWorkbench),
      scope,
      'review',
    )
    expect(withoutProjection.warnings?.[0]).toContain('return-projection-mismatch')
    expect(withoutProjection.inputRefs?.some(item => item.startsWith('patent.figure.projection:'))).toBe(false)

    const duplicateWorkbench = structuredClone(projection)
    const workbenchResource = duplicateWorkbench.resources.find(
      resource => resource.domainType === 'patent.figure.workbench',
    )
    if (workbenchResource === undefined) throw new Error('fixture missing workbench resource')
    duplicateWorkbench.resources.push({
      ...structuredClone(workbenchResource),
      resourceId: ref('d').resourceId,
    })
    const duplicateWorkbenchError = await rejection(
      checkManagedFilingReturnGate(contextWithProjection(duplicateWorkbench), scope, 'review'),
    )
    expect(duplicateWorkbenchError).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(errorMessage(duplicateWorkbenchError)).toContain('存在 2 个图面工作台投影资源')

    const duplicateWorkbenchHead = structuredClone(projection)
    const workbenchWithHeads = duplicateWorkbenchHead.resources.find(
      resource => resource.domainType === 'patent.figure.workbench',
    )
    if (workbenchWithHeads === undefined) throw new Error('fixture missing workbench resource')
    workbenchWithHeads.heads = [workbenchWithHeads.heads[0]!, workbenchWithHeads.heads[0]!]
    const duplicateWorkbenchHeadError = await rejection(
      checkManagedFilingReturnGate(contextWithProjection(duplicateWorkbenchHead), scope, 'review'),
    )
    expect(duplicateWorkbenchHeadError).toMatchObject({ code: 'DEPENDENCY_STALE' })
    expect(errorMessage(duplicateWorkbenchHeadError)).toContain('图面工作台投影存在 2 个当前版本')
  })

  it('fails closed when the case restriction generation changed', async () => {
    const changed = structuredClone(projection)
    changed.restrictionGeneration = 1
    await expect(checkManagedFilingReturnGate(contextWithProjection(changed), scope, 'review'))
      .rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
  })

  it('falls back to base drafts or skips absent roles while checking draft binding', async () => {
    const base = structuredClone(returnBody.baseDrafts)
    const withoutAbstract = {
      claimsDraft: base.claimsDraft,
      specificationDraft: base.specificationDraft,
    }

    const fallback = structuredClone(projection)
    fallback.records[0]!.record.body.requiresDraftReview = false
    fallback.records[0]!.record.body.returnedDrafts = withoutAbstract as never
    fallback.records[0]!.record.body.baseDrafts = base
    const fallbackResult = await checkManagedFilingReturnGate(contextWithProjection(fallback), scope, 'formal')
    expect(fallbackResult.warnings).toEqual([])

    const skipped = structuredClone(projection)
    skipped.records[0]!.record.body.requiresDraftReview = false
    skipped.records[0]!.record.body.returnedDrafts = withoutAbstract as never
    skipped.records[0]!.record.body.baseDrafts = withoutAbstract as never
    const skippedResult = await checkManagedFilingReturnGate(contextWithProjection(skipped), scope, 'formal')
    expect(skippedResult.warnings).toEqual([])
  })

  it('rejects draft updates when commit ancestry cannot traverse missing or repeated parents', async () => {
    const broken = updatedDraftProjection({ order: 'filing-after' })
    const missingParent = `sha256:${'d'.repeat(64)}`
    Object.assign(broken.records[2]!.record.body, {
      parentCommitIds: [missingParent, missingParent],
    })
    await expect(checkManagedFilingReturnGate(contextWithProjection(broken), scope, 'formal', draft()))
      .rejects.toMatchObject({ code: 'DRAFT_STALE' })
  })
})
