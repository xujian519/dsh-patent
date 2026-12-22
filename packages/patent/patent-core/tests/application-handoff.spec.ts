import { describe, expect, it } from 'vitest'
import {
  APPLICATION_DRAFT_DOMAIN_TYPES,
  APPLICATION_PROJECT_CAPABILITY,
  APPLICATION_PROJECT_RECORD_TYPE,
  FIGURE_COMPATIBILITY_CAPABILITY,
  FIGURE_COMPATIBILITY_RECORD_TYPE,
  FIGURE_HANDOFF_CAPABILITY,
  FIGURE_HANDOFF_RECORD_TYPE,
  FIGURE_RETURN_CAPABILITY,
  FIGURE_RETURN_RECORD_TYPE,
  FigureHandoffContractError,
  validateApplicationProject,
  validateFigureCompatibility,
  validateFigureWorkbenchChange,
  validateFigureWorkbenchHandoff,
  validateFigureWorkbenchReturn,
} from '../src/application/handoff.ts'

const matterId = `matter_${'1'.repeat(32)}`
const projectId = `project_${'2'.repeat(32)}`
const operationId = `operation_${'5'.repeat(32)}`
const actorId = `actor_${'6'.repeat(32)}`
const handoffId = `handoff_${'7'.repeat(32)}`
const returnId = `return_${'8'.repeat(32)}`
const digest = `sha256:${'a'.repeat(64)}`
const artifactDigest = 'b'.repeat(64)
const artifactRef = `drawing_artifact@${'c'.repeat(64)}`
const svgSha = 'd'.repeat(64)

function revisionRef(seed = '0') {
  return {
    resourceId: `resource_${seed.repeat(32)}`,
    revisionId: `revision_${seed.repeat(32)}`,
    snapshotDigest: digest,
  }
}

function sourceRef(ref: string, sha256: string, seed: string) {
  return { ref, sha256, resource: revisionRef(seed) }
}

function handoffFixture() {
  return {
    schemaVersion: 1,
    handoffId,
    matterId,
    projectId,
    claimsDraft: revisionRef('1'),
    specificationDraft: revisionRef('2'),
    baseProjection: revisionRef('3'),
    abstractFigureNumber: 2,
    figures: [
      {
        figureId: 'fig-1',
        figureNumber: 1,
        artifact: { ref: artifactRef, artifactDigest, resource: revisionRef('4') },
        sources: {
          input: sourceRef('figure-sources/input.json', svgSha, '5'),
          geometry: sourceRef('figure-sources/geometry.json', svgSha, '6'),
          svg: sourceRef('figure-sources/figure.svg', svgSha, '7'),
        },
      },
      {
        figureId: 'fig-2',
        figureNumber: 2,
        panelSuffix: 'A',
        artifact: { ref: artifactRef, artifactDigest, resource: revisionRef('8') },
        sources: {
          input: sourceRef('figure-sources/input.json', svgSha, '9'),
          geometry: sourceRef('figure-sources/geometry.json', svgSha, 'a'),
          svg: sourceRef('figure-sources/figure.svg', svgSha, 'b'),
          specification: sourceRef('figure-sources/spec.md', svgSha, 'c'),
        },
      },
    ],
    operationId,
    createdAt: '2026-12-21T08:00:00.000Z',
    createdBy: actorId,
    requestDigest: digest,
  }
}

function artifactVersion(seed: string, receiptRef: string | null) {
  return { artifactRef, artifactDigest: seed.repeat(64), receiptRef }
}

function changeFixture() {
  return {
    figureId: 'fig-1',
    figureNumber: 1,
    kinds: ['layout', 'semantic'],
    components: ['part-1'],
    numerals: ['1'],
    views: ['view-1'],
    before: artifactVersion('b', `figure_review@${'e'.repeat(64)}`),
    after: artifactVersion('f', `figure_review@${'9'.repeat(64)}`),
    requiredDraftReviews: ['claims', 'specification'],
    unclassifiedFields: [],
  }
}

function returnFixture() {
  return {
    schemaVersion: 1,
    returnId,
    handoffId,
    matterId,
    projectId,
    baseProjection: revisionRef('3'),
    returnProjection: revisionRef('3'),
    baseDrafts: {
      claimsDraft: revisionRef('1'),
      specificationDraft: revisionRef('2'),
    },
    returnedDrafts: {
      claimsDraft: revisionRef('1'),
      specificationDraft: revisionRef('2'),
    },
    changes: [changeFixture()],
    requiresDraftReview: true,
    draftStale: false,
    operationId,
    returnedAt: '2026-12-21T09:00:00.000Z',
    returnedBy: actorId,
    requestDigest: digest,
  }
}

function firstHandoffFigure(fixture: ReturnType<typeof handoffFixture>) {
  const figure = fixture.figures[0]
  if (figure === undefined) throw new Error('handoff fixture must contain a figure')
  return figure
}

describe('application project and handoff contracts', () => {
  it('freezes record types, capabilities, and draft roles', () => {
    expect(APPLICATION_PROJECT_RECORD_TYPE).toBe('patent.application.project')
    expect(APPLICATION_PROJECT_CAPABILITY).toBe('patent.application.project.v1')
    expect(FIGURE_COMPATIBILITY_RECORD_TYPE).toBe('patent.figure.compatibility')
    expect(FIGURE_COMPATIBILITY_CAPABILITY).toBe('patent.figure.compatibility.v1')
    expect(FIGURE_HANDOFF_RECORD_TYPE).toBe('patent.figure.handoff')
    expect(FIGURE_HANDOFF_CAPABILITY).toBe('patent.figure.handoff.v1')
    expect(FIGURE_RETURN_RECORD_TYPE).toBe('patent.figure.return')
    expect(FIGURE_RETURN_CAPABILITY).toBe('patent.figure.return.v1')
    expect(APPLICATION_DRAFT_DOMAIN_TYPES).toEqual({
      claims: 'patent.application.claims',
      specification: 'patent.application.specification',
      abstract: 'patent.application.abstract',
    })
  })

  it('validates an application project', () => {
    const project = validateApplicationProject({
      schemaVersion: 1,
      projectId,
      title: '弹簧限位装置申请',
      applicationType: 'utility_model',
      operationId,
      requestDigest: digest,
    })
    expect(project).toMatchObject({
      projectId,
      title: '弹簧限位装置申请',
      applicationType: 'utility_model',
      operationId,
      requestDigest: digest,
    })
  })

  it('validates compatibility identity and rejects unsafe legacy case ids', () => {
    expect(validateFigureCompatibility({
      schemaVersion: 1,
      legacyCaseId: 'legacy-case-01',
      origin: 'legacy-projection',
    })).toMatchObject({ legacyCaseId: 'legacy-case-01', origin: 'legacy-projection' })
    expect(() => validateFigureCompatibility({
      schemaVersion: 1,
      legacyCaseId: '../other-case',
      origin: 'legacy-projection',
    })).toThrow(FigureHandoffContractError)
  })

  it('returns a normalized handoff and enforces unique figure identities', () => {
    const handoff = validateFigureWorkbenchHandoff(handoffFixture())
    expect(handoff.figures.map(figure => figure.figureId)).toEqual(['fig-1', 'fig-2'])
    expect(handoff.abstractFigureNumber).toBe(2)

    const duplicateId = handoffFixture()
    duplicateId.figures[1]!.figureId = duplicateId.figures[0]!.figureId
    expect(() => validateFigureWorkbenchHandoff(duplicateId)).toThrow(/figureId/)

    const duplicateNumber = handoffFixture()
    duplicateNumber.figures[1]!.figureNumber = 1
    duplicateNumber.figures[1]!.figureId = 'fig-3'
    delete duplicateNumber.figures[1]!.panelSuffix
    expect(() => validateFigureWorkbenchHandoff(duplicateNumber)).toThrow(/figureNumber/)

    const missingAbstract = handoffFixture()
    missingAbstract.abstractFigureNumber = 9
    expect(() => validateFigureWorkbenchHandoff(missingAbstract)).toThrow(/abstractFigureNumber/)
  })

  it('rejects one resource revision reused across draft roles or figure inputs', () => {
    const sharedDraft = handoffFixture()
    sharedDraft.specificationDraft = { ...sharedDraft.claimsDraft }
    expect(() => validateFigureWorkbenchHandoff(sharedDraft)).toThrow(/specificationDraft\.resourceId/)

    const sharedFigure = handoffFixture()
    firstHandoffFigure(sharedFigure).artifact.resource = { ...sharedFigure.claimsDraft }
    expect(() => validateFigureWorkbenchHandoff(sharedFigure)).toThrow(/artifact\.resource\.resourceId/)

    const sharedSource = handoffFixture()
    firstHandoffFigure(sharedSource).sources.input.resource = {
      ...firstHandoffFigure(sharedSource).artifact.resource,
    }
    expect(() => validateFigureWorkbenchHandoff(sharedSource)).toThrow(/sources\.input\.resource\.resourceId/)

    const sharedReturnDraft = returnFixture()
    sharedReturnDraft.baseDrafts.specificationDraft = { ...sharedReturnDraft.baseDrafts.claimsDraft }
    expect(() => validateFigureWorkbenchReturn(sharedReturnDraft)).toThrow(/baseDrafts\.specificationDraft\.resourceId/)

    const swappedReturnDraft = returnFixture()
    swappedReturnDraft.returnedDrafts.claimsDraft = revisionRef('2')
    swappedReturnDraft.returnedDrafts.specificationDraft = revisionRef('1')
    expect(() => validateFigureWorkbenchReturn(swappedReturnDraft))
      .toThrow(/returnedDrafts\.claimsDraft\.resourceId/)

    const sharedProjectionDraft = returnFixture()
    sharedProjectionDraft.baseDrafts.claimsDraft = revisionRef('3')
    expect(() => validateFigureWorkbenchReturn(sharedProjectionDraft))
      .toThrow(/baseDrafts\.claimsDraft\.resourceId/)

    const switchedProjection = returnFixture()
    switchedProjection.returnProjection = revisionRef('4')
    expect(() => validateFigureWorkbenchReturn(switchedProjection))
      .toThrow(/returnProjection\.resourceId/)

    const switchedDraft = returnFixture()
    switchedDraft.returnedDrafts.claimsDraft = revisionRef('4')
    expect(() => validateFigureWorkbenchReturn(switchedDraft))
      .toThrow(/returnedDrafts\.claimsDraft\.resourceId/)

    const nextRevision = returnFixture()
    nextRevision.returnedDrafts.claimsDraft.revisionId = revisionRef('d').revisionId
    expect(validateFigureWorkbenchReturn(nextRevision).returnedDrafts.claimsDraft).toMatchObject({
      resourceId: nextRevision.baseDrafts.claimsDraft.resourceId,
      revisionId: revisionRef('d').revisionId,
    })

    const withAbstract = {
      ...returnFixture(),
      baseDrafts: { ...returnFixture().baseDrafts, abstractDraft: revisionRef('5') },
      returnedDrafts: { ...returnFixture().returnedDrafts, abstractDraft: revisionRef('5') },
    }
    expect(validateFigureWorkbenchReturn(withAbstract).returnedDrafts.abstractDraft).toMatchObject({
      resourceId: revisionRef('5').resourceId,
    })
  })

  it('rejects malformed ids, digests, refs, and unknown fields', () => {
    const badDigest = handoffFixture()
    badDigest.claimsDraft.snapshotDigest = 'sha256:bad'
    expect(() => validateFigureWorkbenchHandoff(badDigest)).toThrow(/snapshotDigest/)

    const badArtifact = handoffFixture()
    badArtifact.figures[0]!.artifact.ref = 'drawing_artifact@bad'
    expect(() => validateFigureWorkbenchHandoff(badArtifact)).toThrow(/artifact.ref/)

    const badSource = handoffFixture()
    badSource.figures[0]!.sources.svg.sha256 = 'bad'
    expect(() => validateFigureWorkbenchHandoff(badSource)).toThrow(/sources.svg.sha256/)

    expect(() => validateFigureWorkbenchHandoff({ ...handoffFixture(), unexpected: true })).toThrow(/unexpected/)
  })

  it('validates net changes, rejects duplicate kinds, and requires receipt bindings', () => {
    const change = validateFigureWorkbenchChange(changeFixture())
    expect(change).toMatchObject({
      kinds: ['layout', 'semantic'],
      requiredDraftReviews: ['claims', 'specification'],
    })

    const duplicateKind = { ...changeFixture(), kinds: ['layout', 'layout'] }
    expect(() => validateFigureWorkbenchChange(duplicateKind)).toThrow(/kinds/)

    const badReceipt = changeFixture()
    badReceipt.before.receiptRef = 'figure_review@bad'
    expect(() => validateFigureWorkbenchChange(badReceipt)).toThrow(/receiptRef/)
  })

  it('validates a return record and its booleans', () => {
    const result = validateFigureWorkbenchReturn(returnFixture())
    expect(result).toMatchObject({ handoffId, requiresDraftReview: true, draftStale: false })

    const invalid = { ...returnFixture(), requiresDraftReview: 'yes' }
    expect(() => validateFigureWorkbenchReturn(invalid)).toThrow(/requiresDraftReview/)
  })

  it('rejects every scalar contract violation with the failing path', () => {
    expect(() => validateApplicationProject(null)).toThrow(/project: 必须是 JSON 对象/)
    const project = {
      schemaVersion: 1,
      projectId,
      title: '项目',
      applicationType: 'invention',
      operationId,
      requestDigest: digest,
    }
    expect(() => validateApplicationProject({ ...project, schemaVersion: 2 })).toThrow(/project.schemaVersion/)
    expect(() => validateApplicationProject({ ...project, applicationType: 1 })).toThrow(/project.applicationType/)
    expect(() => validateApplicationProject({ ...project, applicationType: 'design' })).toThrow(/project.applicationType/)
    expect(() => validateApplicationProject({ ...project, title: ' ' })).toThrow(/project.title/)
    expect(() => validateApplicationProject({ ...project, operationId: 'bad' })).toThrow(/project.operationId/)
    expect(() => validateApplicationProject({ ...project, requestDigest: 'sha256:bad' })).toThrow(/project.requestDigest/)

    const decimalFigureNumber = handoffFixture()
    firstHandoffFigure(decimalFigureNumber).figureNumber = 1.5
    expect(() => validateFigureWorkbenchHandoff(decimalFigureNumber)).toThrow(/figureNumber/)
    const zeroFigureNumber = handoffFixture()
    firstHandoffFigure(zeroFigureNumber).figureNumber = 0
    expect(() => validateFigureWorkbenchHandoff(zeroFigureNumber)).toThrow(/figureNumber/)
    const objectFigures = { ...handoffFixture(), figures: {} }
    expect(() => validateFigureWorkbenchHandoff(objectFigures)).toThrow(/handoff.figures/)
    const invalidTime = { ...handoffFixture(), createdAt: 'not-a-time' }
    expect(() => validateFigureWorkbenchHandoff(invalidTime)).toThrow(/handoff.createdAt/)

    const numericRef = handoffFixture()
    const first = firstHandoffFigure(numericRef)
    Object.assign(first.sources.input, { ref: 42 })
    expect(() => validateFigureWorkbenchHandoff(numericRef)).toThrow(/sources.input.ref/)
  })

  it('accepts optional handoff fields and rejects unsafe compatibility values', () => {
    const optional = {
      ...handoffFixture(),
      abstractDraft: revisionRef('d'),
      supersedesHandoffId: `handoff_${'9'.repeat(32)}`,
    }
    Reflect.deleteProperty(optional, 'abstractFigureNumber')
    const result = validateFigureWorkbenchHandoff(optional)
    expect(result).toMatchObject({ handoffId, supersedesHandoffId: `handoff_${'9'.repeat(32)}` })
    expect(result.abstractDraft).toBeDefined()
    expect(result.abstractFigureNumber).toBeUndefined()

    const selfSuperseding = { ...handoffFixture(), supersedesHandoffId: handoffId }
    expect(() => validateFigureWorkbenchHandoff(selfSuperseding)).toThrow(/supersedesHandoffId/)

    expect(() => validateFigureCompatibility({
      schemaVersion: 1,
      legacyCaseId: 'a'.repeat(201),
      origin: 'legacy-artifact',
    })).toThrow(/legacyCaseId/)
    expect(() => validateFigureCompatibility({
      schemaVersion: 1,
      legacyCaseId: 'a..b',
      origin: 'legacy-artifact',
    })).toThrow(/legacyCaseId/)
  })

  it('validates optional change fields, rejects empty or duplicate arrays, and requires real differences', () => {
    const allFields = {
      ...changeFixture(),
      panelSuffix: 'A',
      anchors: ['anchor-1'],
      numeralGroups: ['group-1'],
    }
    expect(validateFigureWorkbenchChange(allFields)).toMatchObject({
      panelSuffix: 'A',
      anchors: ['anchor-1'],
      numeralGroups: ['group-1'],
    })

    const minimal = {
      figureId: 'fig-1',
      figureNumber: 1,
      kinds: ['layout'],
      before: artifactVersion('b', null),
      after: artifactVersion('f', null),
      requiredDraftReviews: [],
      unclassifiedFields: [],
    }
    const normalized = validateFigureWorkbenchChange(minimal)
    expect(normalized.components).toBeUndefined()
    expect(normalized.numerals).toBeUndefined()
    expect(normalized.views).toBeUndefined()
    expect(normalized.before.receiptRef).toBeNull()

    expect(() => validateFigureWorkbenchChange({ ...minimal, kinds: [] })).toThrow(/change.kinds/)
    expect(() => validateFigureWorkbenchChange({
      ...minimal,
      numerals: ['1', '1'],
    })).toThrow(/change.numerals/)
    expect(() => validateFigureWorkbenchChange({
      ...minimal,
      requiredDraftReviews: ['claims', 'claims'],
    })).toThrow(/requiredDraftReviews/)
    const same = artifactVersion('b', null)
    expect(() => validateFigureWorkbenchChange({
      ...minimal,
      before: same,
      after: { ...same },
    })).toThrow(/before 与 after/)
  })

  it('rejects duplicate change figure ids in one return', () => {
    const duplicate = returnFixture()
    duplicate.changes.push({ ...changeFixture(), figureNumber: 2 })
    expect(() => validateFigureWorkbenchReturn(duplicate)).toThrow(/changes\[1\]\.figureId/)
  })

  it('exposes the contract error code and failing path', () => {
    const error = new FigureHandoffContractError('invalid-project', 'project.title', '不能为空')
    expect(error).toMatchObject({ name: 'FigureHandoffContractError', code: 'invalid-project', path: 'project.title' })
  })
})
