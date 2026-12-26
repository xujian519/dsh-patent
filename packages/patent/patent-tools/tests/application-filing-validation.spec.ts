import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  validateRecord,
  type Digest,
  type DeviceId,
  type MatterId,
  type OperationId,
  type ProjectId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case/protocol'
import type {
  CaseResourceRevisionRef,
  FigureDraftSnapshot,
  FigureHandoffArtifact,
  FigureHandoffSources,
  FigureId,
  FigureWorkbenchReturn,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ActorId,
  FigureHandoffId,
  FigureReturnId,
} from '@deepseek-ai/dsh-patent-core/workbench-types'
import {
  assertFilingJointValidationCurrent,
  createFilingJointValidationBody,
  filingJointValidationBlockers,
  type FilingJointValidationDrafts,
  type FilingJointValidationInput,
  type FilingJointValidationFigure,
  type FilingJointValidationReturn,
} from '../src/application/filing-validation.ts'

function digest(seed: string): Digest {
  return brandString<Digest>(`sha256:${seed.repeat(64)}`)
}

function revisionRef(seed: string): CaseResourceRevisionRef {
  return {
    resourceId: brandString<ResourceId>(`resource_${seed.repeat(32)}`),
    revisionId: brandString<RevisionId>(`revision_${seed.repeat(32)}`),
    snapshotDigest: digest(seed),
  }
}

function baseDrafts(): FilingJointValidationDrafts {
  return {
    claimsDraft: revisionRef('1'),
    specificationDraft: revisionRef('2'),
    abstractDraft: revisionRef('3'),
  }
}

function updatedRole(ref: CaseResourceRevisionRef, seed: string): CaseResourceRevisionRef {
  return {
    ...ref,
    revisionId: brandString<RevisionId>(`revision_${seed.repeat(32)}`),
    snapshotDigest: digest(seed),
  }
}

function updatedDrafts(): FilingJointValidationDrafts {
  const base = baseDrafts()
  return {
    claimsDraft: updatedRole(base.claimsDraft, 'a'),
    specificationDraft: updatedRole(base.specificationDraft, 'b'),
    abstractDraft: updatedRole(base.abstractDraft, 'c'),
  }
}

function updateRoles(...roles: readonly ('claims' | 'specification' | 'abstract')[]): FilingJointValidationDrafts {
  const base = baseDrafts()
  const next = updatedDrafts()
  return {
    claimsDraft: roles.includes('claims') ? next.claimsDraft : base.claimsDraft,
    specificationDraft: roles.includes('specification') ? next.specificationDraft : base.specificationDraft,
    abstractDraft: roles.includes('abstract') ? next.abstractDraft : base.abstractDraft,
  }
}

function semanticChange(
  requiredDraftReviews: readonly ('claims' | 'specification' | 'abstract')[],
): FigureWorkbenchReturn['changes'][number] {
  return {
    figureId: brandString<FigureId>('figure-1'),
    figureNumber: 1,
    kinds: ['semantic'],
    before: {
      artifactRef: `drawing_artifact@${'4'.repeat(64)}`,
      artifactDigest: '4'.repeat(64),
      receiptRef: null,
    },
    after: {
      artifactRef: `drawing_artifact@${'5'.repeat(64)}`,
      artifactDigest: '5'.repeat(64),
      receiptRef: null,
    },
    requiredDraftReviews,
    unclassifiedFields: [],
  }
}

function asDraftSnapshot(drafts: FilingJointValidationDrafts): FigureDraftSnapshot {
  return {
    claimsDraft: drafts.claimsDraft,
    specificationDraft: drafts.specificationDraft,
    abstractDraft: drafts.abstractDraft,
  }
}

function source(seed: string, resourceSeed: string): FigureHandoffSources['input'] {
  return {
    ref: `figure-sources/${seed}.json`,
    sha256: seed.repeat(64),
    resource: revisionRef(resourceSeed),
  }
}

function baseFigure(formal: boolean): FilingJointValidationFigure {
  return {
    figureId: brandString<FigureId>('figure-1'),
    figureNumber: 1,
    artifact: {
      ref: `drawing_artifact@${'4'.repeat(64)}`,
      artifactDigest: '4'.repeat(64),
      resource: revisionRef('5'),
    } satisfies FigureHandoffArtifact,
    sources: {
      input: source('d', '6'),
      geometry: source('e', '7'),
      svg: source('f', '8'),
      specification: source('1', '9'),
    },
    acceptanceRef: formal ? `figure_acceptance@${'2'.repeat(64)}` : null,
    deliveryReceiptRef: formal ? `figure_review@${'3'.repeat(64)}` : null,
  }
}

function returnRecord(options: {
  readonly drafts?: FilingJointValidationDrafts
  readonly baseDraftsSnapshot?: FigureDraftSnapshot
  readonly returnedDraftsSnapshot?: FigureDraftSnapshot
  readonly requiresDraftReview?: boolean
  readonly draftStale?: boolean
  readonly returnedAt?: string
  readonly changes?: readonly FigureWorkbenchReturn['changes'][number][]
} = {}): FigureWorkbenchReturn {
  const drafts = asDraftSnapshot(options.drafts ?? baseDrafts())
  const baseSnapshot = options.baseDraftsSnapshot ?? drafts
  const returnedSnapshot = options.returnedDraftsSnapshot ?? drafts
  return {
    schemaVersion: 1,
    returnId: brandString<FigureReturnId>(`return_${'f'.repeat(32)}`),
    handoffId: brandString<FigureHandoffId>(`handoff_${'e'.repeat(32)}`),
    matterId: brandString<MatterId>(`matter_${'1'.repeat(32)}`),
    projectId: brandString<ProjectId>(`project_${'2'.repeat(32)}`),
    baseProjection: revisionRef('4'),
    returnProjection: revisionRef('4'),
    baseDrafts: baseSnapshot,
    returnedDrafts: returnedSnapshot,
    changes: [...(options.changes ?? [])],
    requiresDraftReview: options.requiresDraftReview ?? false,
    draftStale: options.draftStale ?? false,
    operationId: brandString<OperationId>(`operation_${'a'.repeat(32)}`),
    returnedAt: options.returnedAt ?? '2026-12-21T08:00:00.000Z',
    returnedBy: brandString<ActorId>(`actor_${'b'.repeat(32)}`),
    requestDigest: digest('c'),
  }
}

function input(options: {
  readonly formal?: boolean
  readonly withReturn?: boolean
  readonly returnOptions?: Parameters<typeof returnRecord>[0]
} = {}): FilingJointValidationInput {
  const formal = options.formal === true
  return {
    schemaVersion: 1,
    matterId: brandString<MatterId>(`matter_${'1'.repeat(32)}`),
    projectId: brandString<ProjectId>(`project_${'2'.repeat(32)}`),
    deliveryProfile: formal ? 'formal' : 'review',
    drafts: baseDrafts(),
    projection: revisionRef('4'),
    figures: [baseFigure(formal)],
    latestReturn: options.withReturn === true
      ? { recordId: digest('9'), returnRecord: returnRecord(options.returnOptions) }
      : null,
    ruleVersion: 'rules-2026.12',
    implementationVersion: 'patent-filing-3',
    restrictionGeneration: 7,
    outputDigests: [digest('0')],
  }
}

function firstFigure(value: FilingJointValidationInput): FilingJointValidationFigure {
  const [figure] = value.figures
  if (figure === undefined) throw new Error('test input must contain one figure')
  return figure
}

function latestReturn(value: FilingJointValidationInput): FilingJointValidationReturn {
  if (value.latestReturn === null) throw new Error('test input must contain a latest return')
  return value.latestReturn
}

const validationId = `validation_${'a'.repeat(32)}`
const producer = {
  kind: 'service' as const,
  id: 'patent-tools-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: brandString<ActorId>(`actor_${'1'.repeat(32)}`),
  deviceId: brandString<DeviceId>(`device_${'2'.repeat(32)}`),
}

describe('managed filing joint validation boundary', () => {
  it('produces a core-valid joint validation body bound to every current input', () => {
    const current = input({ formal: true })
    const body = createFilingJointValidationBody(current, validationId, { outcome: 'passed' })
    const record = validateRecord({
      schemaVersion: 1,
      kind: 'case.validation',
      createdAt: '2026-12-21T08:00:00.000Z',
      producer,
      body,
    })

    expect(record.kind).toBe('case.validation')
    expect(body).toMatchObject({
      capability: 'patent.filing.joint',
      implementationVersion: 'patent-filing-3',
      ruleVersion: 'rules-2026.12',
      outcome: 'passed',
      conditions: [],
      restrictionGeneration: 7,
      integration: { mode: 'joint' },
    })
    expect(body.integration?.revisionRefs).toHaveLength(9)
    expect(body.inputRefs).toContain(`patent.application.project:${String(current.matterId)}:${String(current.projectId)}`)
    expect(body.inputRefs).toContain('patent.filing.profile:formal')
    expect(body.inputRefs.some(ref => ref.startsWith('patent.filing.subject:sha256:'))).toBe(true)
  })

  it('accepts a figure without specification sources, a panel suffix, and a figureless project without a projection', () => {
    const withoutSpecification = input({ formal: false })
    const figure = firstFigure(withoutSpecification)
    const sources = {
      input: figure.sources.input,
      geometry: figure.sources.geometry,
      svg: figure.sources.svg,
    }
    const noSpecBody = createFilingJointValidationBody({
      ...withoutSpecification,
      figures: [{ ...figure, panelSuffix: 'A', sources }],
    }, validationId, { outcome: 'passed' })
    expect(noSpecBody.outcome).toBe('passed')

    const figureless = {
      ...input({ formal: false }),
      projection: null,
      figures: [],
    }
    const body = createFilingJointValidationBody(figureless, validationId, { outcome: 'passed' })
    if (body.integration === undefined) throw new Error('joint validation must include integration evidence')
    expect(body.integration.revisionRefs).toHaveLength(3)
  })

  it('rejects malformed joint-validation inputs at the contract boundary', () => {
    const invalidInput = (mutate: (value: FilingJointValidationInput) => FilingJointValidationInput) => {
      expect(() => createFilingJointValidationBody(mutate(input({ formal: true })), validationId, { outcome: 'passed' }))
        .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }
    const first = (value: FilingJointValidationInput) => firstFigure(value)

    invalidInput(value => ({
      ...value,
      drafts: { ...value.drafts, claimsDraft: { ...value.drafts.claimsDraft, resourceId: 'bad' as ResourceId } },
    }))
    invalidInput((value) => {
      const figure = first(value)
      return {
        ...value,
        figures: [{ ...figure, sources: { ...figure.sources, svg: { ...figure.sources.svg, ref: ' ' } } }],
      }
    })
    invalidInput((value) => {
      const figure = first(value)
      return {
        ...value,
        figures: [{ ...figure, sources: { ...figure.sources, input: { ...figure.sources.input, sha256: 'bad' } } }],
      }
    })
    invalidInput(value => ({
      ...value,
      figures: [{ ...first(value), figureId: brandString<FigureId>(' ') }],
    }))
    invalidInput(value => ({ ...value, figures: [{ ...first(value), figureNumber: 1.5 }] }))
    invalidInput(value => ({ ...value, figures: [{ ...first(value), figureNumber: 0 }] }))
    invalidInput(value => ({ ...value, figures: [{ ...first(value), panelSuffix: '1bad' }] }))
    invalidInput(value => ({
      ...value,
      figures: [{ ...first(value), artifact: { ...first(value).artifact, ref: 'bad' } }],
    }))
    invalidInput(value => ({
      ...value,
      figures: [{ ...first(value), artifact: { ...first(value).artifact, artifactDigest: 'bad' } }],
    }))
    invalidInput(value => ({ ...value, figures: [{ ...first(value), acceptanceRef: 'bad' }] }))
    invalidInput(value => ({ ...value, figures: [{ ...first(value), deliveryReceiptRef: 'bad' }] }))
    invalidInput(value => ({ ...value, figures: [first(value), first(value)] }))
    invalidInput(value => ({
      ...value,
      figures: [
        first(value),
        { ...first(value), figureId: brandString<FigureId>('figure-2') },
      ],
    }))
    invalidInput(value => ({
      ...value,
      figures: [{ ...first(value), artifact: { ...first(value).artifact, resource: value.drafts.claimsDraft } }],
    }))
    invalidInput(value => ({ ...value, outputDigests: ['bad' as Digest] }))
    invalidInput(value => ({ ...value, outputDigests: [digest('1'), digest('1')] }))
    invalidInput(value => ({ ...value, restrictionGeneration: 1.5 }))
    invalidInput(value => ({ ...value, restrictionGeneration: -1 }))
    invalidInput(value => ({ ...value, ruleVersion: ' ' }))
    invalidInput(value => ({ ...value, implementationVersion: ' ' }))
    invalidInput(value => ({
      ...value,
      latestReturn: { recordId: 'bad' as Digest, returnRecord: returnRecord() },
    }))
    invalidInput(value => ({
      ...value,
      latestReturn: {
        recordId: digest('9'),
        returnRecord: { ...returnRecord(), schemaVersion: 2 } as never,
      },
    }))
    invalidInput(value => ({
      ...value,
      latestReturn: {
        recordId: digest('9'),
        returnRecord: { ...returnRecord(), matterId: brandString<MatterId>(`matter_${'f'.repeat(32)}`) },
      },
    }))
    invalidInput(value => ({
      ...value,
      latestReturn: {
        recordId: digest('9'),
        returnRecord: { ...returnRecord(), projectId: brandString<ProjectId>(`project_${'f'.repeat(32)}`) },
      },
    }))

    expect(() => createFilingJointValidationBody(input({ formal: false }), 'bad', { outcome: 'passed' }))
      .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    const blocked = { ...input({ formal: true }), figures: [baseFigure(false)] }
    expect(() => createFilingJointValidationBody(blocked, 'bad', { outcome: 'passed' }))
      .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    expect(() => createFilingJointValidationBody(input({ formal: false }), validationId, {
      outcome: 'failed',
      conditions: [' '],
    })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
  })

  it.each([
    ['claims draft', (value: FilingJointValidationInput) => ({ ...value, drafts: { ...value.drafts, claimsDraft: revisionRef('b') } })],
    ['specification draft', (value: FilingJointValidationInput) => ({ ...value, drafts: { ...value.drafts, specificationDraft: revisionRef('b') } })],
    ['abstract draft', (value: FilingJointValidationInput) => ({ ...value, drafts: { ...value.drafts, abstractDraft: revisionRef('b') } })],
    ['projection', (value: FilingJointValidationInput) => ({ ...value, projection: revisionRef('a') })],
    ['figure artifact', (value: FilingJointValidationInput) => ({
      ...value,
      figures: [{ ...firstFigure(value), artifact: { ...firstFigure(value).artifact, resource: revisionRef('a') } }],
    })],
    ['figure source', (value: FilingJointValidationInput) => ({
      ...value,
      figures: [{
        ...firstFigure(value),
        sources: {
          ...firstFigure(value).sources,
          svg: { ...firstFigure(value).sources.svg, ref: 'figure-sources/changed.svg' },
        },
      }],
    })],
    ['acceptance', (value: FilingJointValidationInput) => ({
      ...value,
      figures: [{ ...firstFigure(value), acceptanceRef: `figure_acceptance@${'b'.repeat(64)}` }],
    })],
    ['delivery receipt', (value: FilingJointValidationInput) => ({
      ...value,
      figures: [{ ...firstFigure(value), deliveryReceiptRef: `figure_review@${'b'.repeat(64)}` }],
    })],
    ['delivery profile', (value: FilingJointValidationInput) => ({ ...value, deliveryProfile: 'review' as const })],
    ['rule version', (value: FilingJointValidationInput) => ({ ...value, ruleVersion: 'rules-2027.01' })],
    ['implementation version', (value: FilingJointValidationInput) => ({ ...value, implementationVersion: 'patent-filing-4' })],
    ['restriction generation', (value: FilingJointValidationInput) => ({ ...value, restrictionGeneration: 8 })],
    ['output digests', (value: FilingJointValidationInput) => ({ ...value, outputDigests: [digest('1')] })],
  ])('rejects a stored validation after %s changes', (_name, mutate) => {
    const original = input({ formal: true })
    const stored = createFilingJointValidationBody(original, validationId, { outcome: 'passed' })
    const changed = mutate(original)
    expect(() => { assertFilingJointValidationCurrent(stored, changed) })
      .toThrow(expect.objectContaining({ code: 'DEPENDENCY_STALE' }))
  })

  it('binds the exact latest return record and makes its replacement or removal stale', () => {
    const original = input({ formal: true, withReturn: true })
    const stored = createFilingJointValidationBody(original, validationId, { outcome: 'passed' })
    expect(() => { assertFilingJointValidationCurrent(stored, original) }).not.toThrow()

    const replaced = {
      ...original,
      latestReturn: { ...latestReturn(original), recordId: digest('8') },
    }
    expect(() => { assertFilingJointValidationCurrent(stored, replaced) })
      .toThrow(expect.objectContaining({ code: 'DEPENDENCY_STALE' }))

    const changedRecord = {
      ...original,
      latestReturn: {
        ...latestReturn(original),
        returnRecord: returnRecord({ returnedAt: '2026-12-21T09:00:00.000Z' }),
      },
    }
    expect(() => { assertFilingJointValidationCurrent(stored, changedRecord) })
      .toThrow(expect.objectContaining({ code: 'DEPENDENCY_STALE' }))

    const removed = { ...original, latestReturn: null }
    expect(() => { assertFilingJointValidationCurrent(stored, removed) })
      .toThrow(expect.objectContaining({ code: 'DEPENDENCY_STALE' }))
  })

  it('rejects a stored validation with missing or non-joint integration evidence', () => {
    const current = input({ formal: false })
    const stored = createFilingJointValidationBody(current, validationId, { outcome: 'passed' })
    const withoutIntegration = { ...stored }
    Reflect.deleteProperty(withoutIntegration, 'integration')
    expect(() => { assertFilingJointValidationCurrent(withoutIntegration, current) })
      .toThrow(expect.objectContaining({ code: 'DEPENDENCY_STALE' }))

    if (stored.integration === undefined) throw new Error('stored validation must contain integration evidence')
    const independent = {
      ...stored,
      integration: { ...stored.integration, mode: 'independent' as const },
    }
    expect(() => { assertFilingJointValidationCurrent(independent, current) })
      .toThrow(expect.objectContaining({ code: 'DEPENDENCY_STALE' }))
  })

  it('blocks a stale returned draft until a new draft revision is supplied', () => {
    const stale = input({ formal: true, withReturn: true, returnOptions: { draftStale: true } })
    expect(filingJointValidationBlockers(stale)).toContainEqual(expect.objectContaining({
      code: 'DRAFT_STALE',
      reason: 'draft-stale',
    }))
    expect(() => createFilingJointValidationBody(stale, validationId, { outcome: 'passed' }))
      .toThrow(expect.objectContaining({ code: 'DRAFT_STALE' }))

    const updated = { ...stale, drafts: updatedDrafts() }
    expect(filingJointValidationBlockers(updated)).toEqual([])
    expect(createFilingJointValidationBody(updated, validationId, { outcome: 'passed' }).outcome).toBe('passed')
  })

  it('requires a draft revision after a semantic return requests draft review', () => {
    const review = input({
      formal: true,
      withReturn: true,
      returnOptions: {
        requiresDraftReview: true,
        changes: [semanticChange(['claims'])],
      },
    })
    expect(filingJointValidationBlockers(review)).toContainEqual(expect.objectContaining({
      code: 'DRAFT_STALE',
      reason: 'draft-review-required',
    }))
    expect(filingJointValidationBlockers({ ...review, drafts: updateRoles('claims') })).toEqual([])
  })

  it('requires every role named by requiredDraftReviews and fails closed when roles are missing', () => {
    const review = (required: readonly ('claims' | 'specification' | 'abstract')[], requiresDraftReview = true) =>
      input({
        formal: true,
        withReturn: true,
        returnOptions: {
          requiresDraftReview,
          changes: [semanticChange(required)],
        },
      })
    const multi = review(['claims', 'specification'])
    expect(filingJointValidationBlockers({ ...multi, drafts: updateRoles('abstract') }))
      .toContainEqual(expect.objectContaining({ code: 'DRAFT_STALE', reason: 'draft-review-required' }))
    expect(filingJointValidationBlockers({ ...multi, drafts: updateRoles('claims') }))
      .toContainEqual(expect.objectContaining({ code: 'DRAFT_STALE', reason: 'draft-review-required' }))
    expect(filingJointValidationBlockers({ ...multi, drafts: updateRoles('claims', 'specification') })).toEqual([])

    const unspecified = review([])
    expect(filingJointValidationBlockers(unspecified))
      .toContainEqual(expect.objectContaining({ code: 'DRAFT_STALE', reason: 'draft-review-required' }))
    expect(filingJointValidationBlockers({ ...unspecified, drafts: updatedDrafts() }))
      .toContainEqual(expect.objectContaining({ code: 'DRAFT_STALE', reason: 'draft-review-required' }))

    const revisionOnly = review(['claims'])
    const sameDigest = { ...baseDrafts().claimsDraft, revisionId: brandString<RevisionId>(`revision_${'d'.repeat(32)}`) }
    expect(filingJointValidationBlockers({
      ...revisionOnly,
      drafts: { ...baseDrafts(), claimsDraft: sameDigest },
    })).toContainEqual(expect.objectContaining({ code: 'DRAFT_STALE', reason: 'draft-review-required' }))
  })

  it('requires all baseline roles to be updated for a stale returned draft and rejects reversion', () => {
    const stale = input({
      formal: true,
      withReturn: true,
      returnOptions: { draftStale: true },
    })
    expect(filingJointValidationBlockers(stale)).toContainEqual(expect.objectContaining({
      code: 'DRAFT_STALE',
      reason: 'draft-stale',
    }))
    expect(filingJointValidationBlockers({ ...stale, drafts: updateRoles('claims', 'specification') }))
      .toContainEqual(expect.objectContaining({ code: 'DRAFT_STALE', reason: 'draft-stale' }))
    expect(filingJointValidationBlockers({ ...stale, drafts: updatedDrafts() })).toEqual([])

    const reverted = input({
      formal: true,
      withReturn: true,
      returnOptions: {
        draftStale: true,
        changes: [semanticChange(['claims'])],
      },
    })
    const base = baseDrafts()
    const revertedClaims: CaseResourceRevisionRef = {
      ...base.claimsDraft,
      snapshotDigest: digest('d'),
    }
    expect(filingJointValidationBlockers({
      ...reverted,
      drafts: {
        ...reverted.drafts,
        claimsDraft: revertedClaims,
      },
    })).toContainEqual(expect.objectContaining({ code: 'DRAFT_STALE', reason: 'draft-stale' }))
  })

  it('requires current acceptance and signing receipts for formal filing only', () => {
    const formalFigure = { ...baseFigure(false) }
    const formal = { ...input({ formal: true }), figures: [formalFigure] }
    const blockers = filingJointValidationBlockers(formal)
    expect(blockers.map(blocker => blocker.code)).toEqual(['APPROVAL_REQUIRED', 'APPROVAL_REQUIRED'])
    expect(blockers.map(blocker => blocker.reason)).toEqual([
      'acceptance-missing:figure-1',
      'delivery-receipt-missing:figure-1',
    ])
    expect(() => createFilingJointValidationBody(formal, validationId, { outcome: 'passed' }))
      .toThrow(expect.objectContaining({ code: 'APPROVAL_REQUIRED' }))

    const review = { ...input({ formal: false }), figures: [formalFigure] }
    expect(filingJointValidationBlockers(review)).toEqual([])
    expect(createFilingJointValidationBody(review, validationId, { outcome: 'passed' }).outcome).toBe('passed')
  })

  it('rejects a projection that has moved after the latest return', () => {
    const current = input({ formal: true, withReturn: true })
    const moved = { ...current, projection: revisionRef('a') }
    expect(filingJointValidationBlockers(moved)).toContainEqual(expect.objectContaining({
      code: 'REVISION_STALE',
      reason: 'return-projection-mismatch',
    }))
    expect(() => createFilingJointValidationBody(moved, validationId, { outcome: 'passed' }))
      .toThrow(expect.objectContaining({ code: 'REVISION_STALE' }))
  })

  it('records a failed validation with blockers and never accepts it as current', () => {
    const formal = { ...input({ formal: true }), figures: [baseFigure(false)] }
    const failed = createFilingJointValidationBody(formal, validationId, {
      outcome: 'failed',
      conditions: ['filing-engine-rejected'],
    })
    expect(failed.outcome).toBe('failed')
    expect(failed.conditions).toEqual([
      'acceptance-missing:figure-1',
      'delivery-receipt-missing:figure-1',
      'filing-engine-rejected',
    ])
    expect(() => { assertFilingJointValidationCurrent(failed, formal) })
      .toThrow(expect.objectContaining({ code: 'APPROVAL_REQUIRED' }))

    const review = input({ formal: false })
    const failedWithoutBlocker = createFilingJointValidationBody(review, validationId, { outcome: 'failed' })
    expect(() => { assertFilingJointValidationCurrent(failedWithoutBlocker, review) })
      .toThrow(expect.objectContaining({ code: 'DEPENDENCY_STALE' }))
  })

  it('rejects inconsistent inputs instead of constructing a passable validation', () => {
    const noProjection = { ...input({ formal: false }), projection: null }
    expect(() => createFilingJointValidationBody(noProjection, validationId, { outcome: 'passed' }))
      .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))

    const duplicateFigure = {
      ...input({ formal: false }),
      figures: [baseFigure(false), baseFigure(false)],
    }
    expect(() => createFilingJointValidationBody(duplicateFigure, validationId, { outcome: 'passed' }))
      .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))

    const passedWithConditions = input({ formal: false })
    expect(() => createFilingJointValidationBody(passedWithConditions, validationId, {
      outcome: 'passed',
      conditions: ['unresolved'],
    })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
  })

  it('accepts a newer abstract draft when the return baseline omitted that role', () => {
    const snapshot = asDraftSnapshot(baseDrafts())
    const withoutAbstract: FigureDraftSnapshot = {
      claimsDraft: snapshot.claimsDraft,
      specificationDraft: snapshot.specificationDraft,
    }
    const updated = {
      ...input({
        formal: true,
        withReturn: true,
        returnOptions: {
          requiresDraftReview: true,
          changes: [semanticChange(['abstract'])],
          baseDraftsSnapshot: withoutAbstract,
          returnedDraftsSnapshot: snapshot,
        },
      }),
      drafts: updateRoles('abstract'),
    }
    expect(filingJointValidationBlockers(updated)).toEqual([])
    expect(createFilingJointValidationBody(updated, validationId, { outcome: 'passed' }).outcome).toBe('passed')
  })

  it('rejects missing, reassigned, and reverted draft roles in return review checks', () => {
    const snapshot = asDraftSnapshot(baseDrafts())
    const withoutAbstract: FigureDraftSnapshot = {
      claimsDraft: snapshot.claimsDraft,
      specificationDraft: snapshot.specificationDraft,
    }

    const missingReturned = input({
      formal: true,
      withReturn: true,
      returnOptions: {
        requiresDraftReview: true,
        changes: [semanticChange(['abstract'])],
        baseDraftsSnapshot: withoutAbstract,
        returnedDraftsSnapshot: withoutAbstract,
      },
    })
    expect(filingJointValidationBlockers(missingReturned)).toContainEqual(expect.objectContaining({
      code: 'DRAFT_STALE',
      reason: 'draft-review-required',
    }))

    const reassignedClaims: CaseResourceRevisionRef = {
      ...updatedDrafts().claimsDraft,
      resourceId: brandString<ResourceId>(`resource_${'d'.repeat(32)}`),
    }
    const reassigned = {
      ...input({
        formal: true,
        withReturn: true,
        returnOptions: {
          requiresDraftReview: true,
          changes: [semanticChange(['claims'])],
        },
      }),
      drafts: { ...baseDrafts(), claimsDraft: reassignedClaims },
    }
    expect(filingJointValidationBlockers(reassigned)).toContainEqual(expect.objectContaining({
      code: 'DRAFT_STALE',
      reason: 'draft-review-required',
    }))

    const reverted = {
      ...input({
        formal: true,
        withReturn: true,
        returnOptions: {
          requiresDraftReview: true,
          changes: [semanticChange(['claims'])],
          baseDraftsSnapshot: asDraftSnapshot(baseDrafts()),
          returnedDraftsSnapshot: asDraftSnapshot(updatedDrafts()),
        },
      }),
      drafts: baseDrafts(),
    }
    expect(filingJointValidationBlockers(reverted)).toContainEqual(expect.objectContaining({
      code: 'DRAFT_STALE',
      reason: 'draft-review-required',
    }))

    const baseOnlyAbstract = input({
      formal: true,
      withReturn: true,
      returnOptions: {
        draftStale: true,
        baseDraftsSnapshot: asDraftSnapshot(baseDrafts()),
        returnedDraftsSnapshot: withoutAbstract,
      },
    })
    expect(filingJointValidationBlockers(baseOnlyAbstract)).toContainEqual(expect.objectContaining({
      code: 'DRAFT_STALE',
      reason: 'draft-stale',
    }))
  })

  it('keeps patent-filing independent of the case store', async () => {
    const raw = await readFile(new URL('../../patent-filing/package.json', import.meta.url), 'utf8')
    const manifest = JSON.parse(raw) as {
      readonly dependencies?: Readonly<Record<string, string>>
      readonly peerDependencies?: Readonly<Record<string, string>>
      readonly devDependencies?: Readonly<Record<string, string>>
    }
    const dependencies = {
      ...manifest.dependencies,
      ...manifest.peerDependencies,
      ...manifest.devDependencies,
    }
    expect(dependencies['@deepseek-ai/dsh-patent-case']).toBeUndefined()
  })
})
