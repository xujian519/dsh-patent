import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  WORKBENCH_DTO_V2,
  approvalCaseId,
  cadReviewThreadDigest,
  serializeCadReviewThread,
  type ApprovalReceipt,
  type CadReviewThread,
  type CaseId,
  type FigureId,
} from '@deepseek-ai/dsh-patent-core'
import type { ComponentId, PdirSemantic } from '@deepseek-ai/dsh-patent-core'
import { createApprovalReceiptVerifier, putApprovalReceipt, putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { WorkbenchCaseReader } from '../src/case-reader.ts'
import { buildFigureIssues } from '../src/figure-issues.ts'
import { PatentWorkbenchService } from '../src/rpc.ts'
import {
  FIXTURE_APPROVAL_ISSUER,
  FIXTURE_APPROVAL_KEY,
  buildFixtureFigure,
  prepareWorkbenchCaseRoot,
  readWorkbenchFixture,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

const tempRoots: string[] = []
let baseRoot: string

function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

beforeAll(async () => {
  baseRoot = tempRoot('dsh-workbench-reader-')
  await prepareWorkbenchCaseRoot(baseRoot)
}, 120_000)

afterAll(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('WorkbenchCaseReader', () => {
  it('lists all three baseline cases with read-only capabilities and explicit limits', async () => {
    const reader = new WorkbenchCaseReader(baseRoot)
    const cases = await reader.listCaseSummaries()
    expect(cases.map(item => item.caseId)).toEqual([
      'invention-figureless',
      'invention-method-flowchart',
      'utility-model-shell-spring',
    ])
    const utility = cases.find(item => item.caseId === 'utility-model-shell-spring')
    expect(utility).toMatchObject({
      version: WORKBENCH_DTO_V2,
      title: '一种弹簧限位装置',
      applicationType: 'utility_model',
      figureNumbers: [1, 2],
      abstractFigureNumber: 2,
    })
    expect(utility?.currentVersions.map(version => version.figureId)).toEqual(['fig-1', 'fig-2'])
    expect(utility?.capabilities.find(capability => capability.name === 'read-only')?.available).toBe(true)
    for (const name of ['restricted-edit', 'b3-reduced-copy-review', 'b4-finished-document-review', 'd4-coverage-matrix'] as const) {
      const capability = utility?.capabilities.find(candidate => candidate.name === name)
      expect(capability?.available).toBe(false)
      expect(capability?.reason).toBeTruthy()
    }
    expect(utility?.limitations.length).toBeGreaterThan(0)

    const figureless = cases.find(item => item.caseId === 'invention-figureless')
    expect(figureless).toMatchObject({ figureNumbers: [], currentVersions: [], applicationType: 'invention' })
    expect(figureless?.abstractFigureNumber).toBeUndefined()
  })

  it('reads the utility model snapshot with PDIR tree, checks, measured issues, and evidence sources', async () => {
    const reader = new WorkbenchCaseReader(baseRoot)
    const snapshot = await reader.readFigureSnapshot('utility-model-shell-spring', 'fig-1')
    expect(snapshot.version).toBe(WORKBENCH_DTO_V2)
    expect(snapshot.caseId).toBe('utility-model-shell-spring')
    expect(snapshot.figureId).toBe('fig-1')
    expect(snapshot.figureNumber).toBe(1)
    expect(snapshot.evidenceGrade).toBe('pdir')
    expect(snapshot.abstractFigure).toBe(false)
    expect(snapshot.pdir.semantic.document.components.map(component => component.numeral)).toEqual(['1', '2', '3'])
    expect(snapshot.pdir.semantic.document.components.map(component => component.name)).toEqual(['壳体', '弹簧', '限位套'])
    expect(snapshot.pdir.geometry?.widthMm).toBeGreaterThan(0)
    expect(snapshot.checks.renderCheck.status).toBe('failed')
    expect(snapshot.checks.annotationCheck.status).toBe('passed')
    expect(snapshot.checks.analysisComparison.status).toBe('passed')
    expect(snapshot.checks.evidenceCheck.status).toBe('not_assessed')
    expect(snapshot.sourceDigests.map(source => source.role)).toEqual(['input', 'geometry', 'svg', 'specification'])
    expect(snapshot.sourceDigests.every(source => source.present)).toBe(true)
    const clearance = snapshot.issues.find(issue => issue.check === 'text-clearance')
    expect(clearance).toBeDefined()
    expect(clearance).toMatchObject({
      severity: 'blocking',
      status: 'failed',
      measured: { value: 1.4, unit: 'mm' },
      locatable: true,
      ruleSource: { ruleId: 'text-clearance', version: '2' },
    })
    expect(clearance?.location.componentId).toBeDefined()
    expect(clearance?.location.viewId).toBe('view:fig-1')
    expect(clearance?.location.region).toBeDefined()
    expect(clearance?.location.specParagraph).toBe('具体实施方式#1')
    const otherFigure = await reader.readFigureSnapshot('utility-model-shell-spring', 'fig-2')
    expect(otherFigure.abstractFigure).toBe(true)
    expect(otherFigure.pdir.semantic.document.components.map(component => component.name)).toEqual(['壳体', '弹簧', '限位套'])
  })

  it('locates flowchart missing-mark issues to part, region, and specification paragraph', async () => {
    const reader = new WorkbenchCaseReader(baseRoot)
    const snapshot = await reader.readFigureSnapshot('invention-method-flowchart', 'fig-1')
    expect(snapshot.checks.renderCheck.status).toBe('failed')
    expect(snapshot.checks.analysisComparison.status).toBe('failed')
    expect(snapshot.checks.annotationCheck.status).toBe('passed')
    const missing = snapshot.issues.filter(issue => issue.check === 'missing-mark')
    expect(missing).toHaveLength(6)
    for (const issue of missing) {
      expect(issue.locatable).toBe(true)
      expect(issue.location.figureNumber).toBe(1)
      expect(issue.location.figureId).toBe('fig-1')
      expect(issue.location.numeral).toBeDefined()
      expect(issue.location.componentId).toBeDefined()
      expect(issue.location.viewId).toBe('view:fig-1')
      expect(issue.location.region).toBeDefined()
      expect(issue.location.specParagraph).toBe('具体实施方式#1')
    }
    expect(missing.find(issue => issue.location.numeral === '1')?.location.componentId).toBe('start')
  })

  it('reads SVG media and specification paragraphs bound to the snapshot', async () => {
    const reader = new WorkbenchCaseReader(baseRoot)
    const snapshot = await reader.readFigureSnapshot('utility-model-shell-spring', 'fig-1')
    const media = await reader.readFigureMedia('utility-model-shell-spring', 'fig-1')
    expect(media.svgText).toContain('<svg')
    expect(media.artifactRef).toBe(snapshot.artifactRef)
    expect(media.artifactDigest).toBe(snapshot.artifactDigest)
    expect(media.svgSha256).toBe(snapshot.svgSha256)
    expect(media.bytes).toBeGreaterThan(0)
    const paragraph = await reader.readSpecificationParagraph('utility-model-shell-spring', '具体实施方式#1')
    expect(paragraph).toMatchObject({ version: WORKBENCH_DTO_V2, caseId: 'utility-model-shell-spring', found: true })
    expect(paragraph.text).toContain('壳体1支撑所述弹簧2')
    const absent = await reader.readSpecificationParagraph('utility-model-shell-spring', '具体实施方式#99')
    expect(absent.found).toBe(false)
    expect(absent.text).toBeUndefined()
    await expect(reader.readFigureSnapshot('invention-figureless', 'fig-1')).rejects.toMatchObject({
      workbenchError: { code: 'FIGURE_NOT_FOUND' },
    })
  })

  it('validates the current pointer when reading the current version by artifact reference', async () => {
    const reader = new WorkbenchCaseReader(baseRoot)
    const current = await reader.readFigureSnapshot('utility-model-shell-spring', 'fig-1')
    const byRef = await reader.readFigureVersionSnapshot('utility-model-shell-spring', 'fig-1', current.artifactRef)
    expect(byRef.artifactRef).toBe(current.artifactRef)
    expect(byRef.artifactDigest).toBe(current.artifactDigest)
  })

  it('rejects invalid case ids, path traversal, and cross-case artifact references', async () => {
    const reader = new WorkbenchCaseReader(baseRoot)
    await expect(reader.readCaseSummary('../../../etc/passwd')).rejects.toMatchObject({
      workbenchError: { code: 'INVALID_CASE_ID' },
    })
    await expect(reader.readFigureSnapshot('utility-model-shell-spring', '../../etc/passwd')).rejects.toMatchObject({
      workbenchError: { code: 'PATH_NOT_ALLOWED' },
    })
    await expect(
      reader.readFigureVersionSnapshot('utility-model-shell-spring', 'fig-1', 'drawing_artifact@../../etc/passwd'),
    ).rejects.toMatchObject({ workbenchError: { code: 'PATH_NOT_ALLOWED' } })

    const root = tempRoot('dsh-workbench-cross-')
    cpSync(baseRoot, root, { recursive: true })
    const pointerPath = join(root, 'utility-model-shell-spring', 'figure-sources', 'current', 'fig1.json')
    chmodSync(pointerPath, 0o644)
    const pointer = JSON.parse(readFileSync(pointerPath, 'utf8')) as Record<string, unknown>
    const flowPointerPath = join(root, 'invention-method-flowchart', 'figure-sources', 'current', 'fig1.json')
    const flowPointer = JSON.parse(readFileSync(flowPointerPath, 'utf8')) as { artifactRef: string; artifactDigest: string }
    const flowArtifactFile = join(root, 'invention-method-flowchart', 'artifacts', `${flowPointer.artifactRef}.json`)
    cpSync(
      flowArtifactFile,
      join(root, 'utility-model-shell-spring', 'artifacts', `${flowPointer.artifactRef}.json`),
    )
    writeFileSync(pointerPath, JSON.stringify({
      ...pointer,
      artifactRef: flowPointer.artifactRef,
      artifactDigest: flowPointer.artifactDigest,
    }), 'utf8')
    const crossReader = new WorkbenchCaseReader(root)
    await expect(crossReader.readFigureSnapshot('utility-model-shell-spring', 'fig-1')).rejects.toMatchObject({
      workbenchError: { code: 'CROSS_CASE_REFERENCE' },
    })
  })

  it('reports missing artifacts and missing SVG sources without crashing or inventing passes', async () => {
    const missingArtifactRoot = tempRoot('dsh-workbench-missing-artifact-')
    cpSync(baseRoot, missingArtifactRoot, { recursive: true })
    const pointerPath = join(missingArtifactRoot, 'utility-model-shell-spring', 'figure-sources', 'current', 'fig1.json')
    const pointer = JSON.parse(readFileSync(pointerPath, 'utf8')) as { artifactRef: string; sources: { svg: { ref: string } } }
    unlinkSync(join(missingArtifactRoot, 'utility-model-shell-spring', 'artifacts', `${pointer.artifactRef}.json`))
    const reader = new WorkbenchCaseReader(missingArtifactRoot)
    await expect(reader.readFigureSnapshot('utility-model-shell-spring', 'fig-1')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
    await expect(reader.readFigureMedia('utility-model-shell-spring', 'fig-1')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const missingSvgRoot = tempRoot('dsh-workbench-missing-svg-')
    cpSync(baseRoot, missingSvgRoot, { recursive: true })
    const svgPointerPath = join(missingSvgRoot, 'utility-model-shell-spring', 'figure-sources', 'current', 'fig1.json')
    const svgPointer = JSON.parse(readFileSync(svgPointerPath, 'utf8')) as { sources: { svg: { ref: string } } }
    unlinkSync(join(missingSvgRoot, 'utility-model-shell-spring', svgPointer.sources.svg.ref))
    const svgReader = new WorkbenchCaseReader(missingSvgRoot)
    const snapshot = await svgReader.readFigureSnapshot('utility-model-shell-spring', 'fig-1')
    expect(snapshot.sourceDigests.find(source => source.role === 'svg')?.present).toBe(false)
    expect(snapshot.checks.renderCheck.status).toBe('not_assessed')
    await expect(svgReader.readFigureMedia('utility-model-shell-spring', 'fig-1')).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
  })

  it('keeps the previous immutable version readable after a second build advances the current pointer', async () => {
    const root = tempRoot('dsh-workbench-versions-')
    const prepared = await prepareWorkbenchCaseRoot(root, ['utility-model-shell-spring.json'])
    const caseId = prepared.caseIds[0] as string
    const reader = new WorkbenchCaseReader(root)
    const oldSnapshot = await reader.readFigureSnapshot(caseId, 'fig-1')
    const oldMedia = await reader.readFigureMedia(caseId, 'fig-1')
    const fixture = readWorkbenchFixture('utility-model-shell-spring.json')
    const figure = fixture.figures[0]!
    const modified = structuredClone(figure.input)
    const sections = modified['sections'] as { parts: Array<{ outline: number[][] }> }
    sections.parts[0]!.outline[0]![0] = 6
    const rebuilt = await buildFixtureFigure(join(root, caseId), fixture, figure, modified)
    expect(rebuilt.artifactRef).not.toBe(oldSnapshot.artifactRef)
    const current = await reader.readFigureSnapshot(caseId, 'fig-1')
    expect(current.artifactRef).toBe(rebuilt.artifactRef)
    const versions = await reader.listFigureVersions(caseId, 'fig-1')
    expect(versions).toHaveLength(2)
    expect(versions[0]).toMatchObject({ artifactRef: rebuilt.artifactRef, current: true, evidenceGrade: 'pdir' })
    expect(versions[1]).toMatchObject({ artifactRef: oldSnapshot.artifactRef, current: false })
    const historical = await reader.readFigureVersionSnapshot(caseId, 'fig-1', oldSnapshot.artifactRef)
    expect(historical.artifactRef).toBe(oldSnapshot.artifactRef)
    expect(historical.artifactDigest).toBe(oldSnapshot.artifactDigest)
    expect(historical.svgSha256).toBe(oldSnapshot.svgSha256)
    const historicalMedia = await reader.readFigureVersionMedia(caseId, 'fig-1', oldSnapshot.artifactRef)
    expect(historicalMedia.svgText).toBe(oldMedia.svgText)
    expect(historicalMedia.svgSha256).toBe(oldMedia.svgSha256)
  })

  it('marks duplicate figure numbers, deleted parts, and missing specification text as non-locatable or unquoted', async () => {
    const reader = new WorkbenchCaseReader(baseRoot)
    const snapshot = await reader.readFigureSnapshot('utility-model-shell-spring', 'fig-1')
    const baseInput = {
      caseId: snapshot.caseId,
      figureId: snapshot.figureId,
      figureNumber: snapshot.figureNumber,
      figureNumbers: [1, 1],
      semantic: snapshot.pdir.semantic,
      ...(snapshot.pdir.geometry === undefined ? {} : { geometry: snapshot.pdir.geometry }),
      checks: snapshot.checks,
      ruleVersion: '1',
    }
    const duplicates = buildFigureIssues(baseInput)
    expect(duplicates.length).toBeGreaterThan(0)
    expect(duplicates.every(issue => !issue.locatable && issue.locationProblem === '存在同号图，无法唯一定位')).toBe(true)

    const noSpec = buildFigureIssues({ ...baseInput, figureNumbers: [1] })
    const noSpecClearance = noSpec.find(issue => issue.check === 'text-clearance')
    expect(noSpecClearance?.locatable).toBe(true)
    expect(noSpecClearance?.location.specParagraph).toBeUndefined()

    const cloned = structuredClone(snapshot.pdir.semantic)
    const semantic: PdirSemantic = {
      ...cloned,
      figures: cloned.figures.map(figure => figure.id === snapshot.figureId
        ? {
          ...figure,
          issues: [...figure.issues, {
            code: 'not-assessed' as const,
            message: '旧部件证据失效',
            severity: 'advisory' as const,
            componentId: 'deleted-component' as ComponentId,
          }],
        }
        : figure),
    }
    expect(semantic.figures.some(figure => figure.issues.some(issue => issue.message === '旧部件证据失效'))).toBe(true)
    const deleted = buildFigureIssues({ ...baseInput, figureNumbers: [1], semantic })
    const deletedIssue = deleted.find(issue => issue.message === '旧部件证据失效')
    expect(deletedIssue).toMatchObject({
      locatable: false,
      locationProblem: '部件已删除，问题可能过期',
      location: { componentId: 'deleted-component' },
    })
  })

  it('lists CAD review thread heads with projections and source/mapping invalidation', async () => {
    const root = tempRoot('dsh-workbench-review-threads-')
    const caseId = 'utility-model-shell-spring'
    const caseDir = join(root, caseId)
    cpSync(join(baseRoot, caseId), caseDir, { recursive: true })
    const reader = new WorkbenchCaseReader(root)
    const snapshot = await reader.readFigureSnapshot(caseId, 'fig-1')
    const geometry = snapshot.pdir.geometry
    const anchor = geometry?.anchors[0]
    expect(anchor).toBeDefined()
    if (geometry === undefined || anchor === undefined) return

    const staleBundle = {
      ref: `cad_source_bundle@${'a'.repeat(64)}`,
      sha256: 'a'.repeat(64),
      mediaType: 'application/json' as const,
    }
    const staleMapping = {
      ref: `cad_mapping_resolution@${'b'.repeat(64)}`,
      sha256: 'b'.repeat(64),
      mediaType: 'application/json' as const,
    }
    const staleState = {
      ref: `cad_state_manifest@${'d'.repeat(64)}`,
      sha256: 'd'.repeat(64),
      mediaType: 'application/json' as const,
    }
    const first: CadReviewThread = {
      schemaVersion: 1,
      threadId: 'thread-1',
      scope: { scopeType: 'case', caseId },
      componentId: String(anchor.componentId),
      ruleId: 'feature-position',
      sourceBundleRef: staleBundle,
      status: 'open',
      messages: [{ authorRole: 'reviewer', authorLabel: '代理师', text: '请核对孔位', at: '2026-12-24T10:00:00.000Z' }],
      attachments: [{ ref: `figure-sources/${'c'.repeat(64)}.png`, sha256: 'c'.repeat(64), mediaType: 'image/png' }],
      locationHint: { point3d: [1, 2, 3], view: 'front' },
    }
    const second: CadReviewThread = {
      ...first,
      status: 'addressed',
      messages: [
        ...first.messages,
        { authorRole: 'agent', authorLabel: '绘图代理', text: '已调整', at: '2026-12-24T09:00:00.000Z' },
      ],
      parentRevisionSha256: cadReviewThreadDigest(first),
    }
    const third: CadReviewThread = {
      ...second,
      messages: [
        ...second.messages,
        { authorRole: 'agent', authorLabel: '绘图代理', text: '补充证据', at: '2026-12-24T09:30:00.000Z' },
      ],
      parentRevisionSha256: cadReviewThreadDigest(second),
    }
    const other: CadReviewThread = {
      ...first,
      threadId: 'thread-2',
      componentId: String(anchor.componentId),
      mappingRef: staleMapping,
      stateRef: staleState,
      messages: [{ authorRole: 'reviewer', authorLabel: '代理师', text: '检查映射失效', at: '2026-12-24T08:00:00.000Z' }],
    }
    const refs = new Map<string, string>()
    for (const thread of [first, second, third, other]) {
      const stored = await putContentAddressed(caseDir, 'cad_review_thread', serializeCadReviewThread(thread))
      expect(stored.ref).toBe(`cad_review_thread@${cadReviewThreadDigest(thread)}`)
      refs.set(`${thread.threadId}:${thread.status}:${String(thread.messages.length)}`, stored.ref)
    }

    const result = await reader.listCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      caseId: caseId as CaseId,
      figureId: 'fig-1' as FigureId,
    })
    expect(result.version).toBe(WORKBENCH_DTO_V2)
    expect(result.caseId).toBe(caseId)
    expect(result.threads.map(item => item.thread.threadId)).toEqual(['thread-1', 'thread-2'])

    const thread1 = result.threads[0]
    expect(thread1?.ref).toBe(refs.get('thread-1:addressed:3'))
    expect(thread1?.thread.status).toBe('addressed')
    expect(thread1?.sourceStatus).toBe('stale')
    expect(thread1?.mappingStatus).toBe('not_applicable')
    expect(thread1?.stateStatus).toBe('not_applicable')
    expect(thread1?.resolutionStatus).toBe('not_applicable')
    expect(thread1?.invalidatedScopes).toEqual(['cad-source'])
    expect(thread1?.projections[0]).toMatchObject({
      threadId: 'thread-1',
      componentId: String(anchor.componentId),
      ruleId: 'feature-position',
    })
    const viewProjection = thread1?.projections[0]?.views.find(view => view.viewId === anchor.viewId)
    expect(viewProjection).toMatchObject({
      viewId: anchor.viewId,
      pointSharedMm: anchor.point,
      visibility: anchor.visibility,
      coordinateSpace: 'pdir-shared-mm',
      canvasConversion: 'not-required',
    })

    const thread2 = result.threads[1]
    expect(thread2?.sourceStatus).toBe('stale')
    expect(thread2?.mappingStatus).toBe('stale')
    expect(thread2?.stateStatus).toBe('stale')
    expect(thread2?.invalidatedScopes).toEqual(['cad-source', 'cad-mapping', 'cad-state'])
  })

  it('verifies closed thread receipts against the bound parent and marks unverified closures', async () => {
    const root = tempRoot('dsh-workbench-review-closures-')
    const caseId = 'utility-model-shell-spring'
    const caseDir = join(root, caseId)
    cpSync(join(baseRoot, caseId), caseDir, { recursive: true })
    const parent: CadReviewThread = {
      schemaVersion: 1,
      threadId: 'thread-verified',
      scope: { scopeType: 'case', caseId },
      componentId: 'section_part_fig-1_0',
      ruleId: 'feature-position',
      sourceBundleRef: {
        ref: `cad_source_bundle@${'a'.repeat(64)}`,
        sha256: 'a'.repeat(64),
        mediaType: 'application/json',
      },
      status: 'open',
      messages: [{ authorRole: 'reviewer', authorLabel: '代理师', text: '请核对孔位', at: '2026-12-24T10:00:00.000Z' }],
      attachments: [],
    }
    const parentDigest = cadReviewThreadDigest(parent)
    const receipt: ApprovalReceipt = {
      version: 1,
      caseId: approvalCaseId(caseId),
      scope: 'evidence-confirmation',
      decision: 'approved',
      reviewer: '代理师',
      reviewedAt: '2026-12-24T11:00:00.000Z',
      issuer: FIXTURE_APPROVAL_ISSUER,
      evidenceDigest: parentDigest,
    }
    const storedReceipt = await putApprovalReceipt(caseDir, receipt, FIXTURE_APPROVAL_KEY)
    const closed: CadReviewThread = {
      ...parent,
      status: 'closed',
      resolutionReceiptRef: storedReceipt.receiptRef,
      parentRevisionSha256: parentDigest,
    }
    await putContentAddressed(caseDir, 'cad_review_thread', serializeCadReviewThread(parent))
    await putContentAddressed(caseDir, 'cad_review_thread', serializeCadReviewThread(closed))
    const forged: CadReviewThread = {
      ...closed,
      threadId: 'thread-forged',
    }
    await putContentAddressed(caseDir, 'cad_review_thread', serializeCadReviewThread(forged))

    const reader = new WorkbenchCaseReader(root, {
      approvals: createApprovalReceiptVerifier({
        trustedIssuers: [FIXTURE_APPROVAL_ISSUER],
        signatureKey: FIXTURE_APPROVAL_KEY,
      }),
    })
    const result = await reader.listCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      caseId: caseId as CaseId,
      figureId: 'fig-1' as FigureId,
    })
    const verified = result.threads.find(item => item.thread.threadId === 'thread-verified')
    expect(verified).toMatchObject({ resolutionStatus: 'verified', stateStatus: 'not_applicable' })
    expect(verified?.invalidatedScopes).not.toContain('resolution-receipt')
    const unverified = result.threads.find(item => item.thread.threadId === 'thread-forged')
    expect(unverified).toMatchObject({ resolutionStatus: 'unverified' })
    expect(unverified?.invalidatedScopes).toContain('resolution-receipt')
  })

  it('exposes the reader through the typed Remote service and maps failures to stable codes', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(PatentWorkbenchService, { caseRoot: baseRoot })
      const service = ctx.get('patentWorkbench') as PatentWorkbenchService
      expect(service).toBeInstanceOf(PatentWorkbenchService)
      const signal = new AbortController().signal
      const cases = await service.listCases(signal)
      expect(cases.map(item => item.caseId)).toContain('utility-model-shell-spring')
      const snapshot = await service.readFigureSnapshot('utility-model-shell-spring', 'fig-1', signal)
      expect(snapshot.figureId).toBe('fig-1')
      const failure = await service.readCaseSummary('../bad', signal).catch((error: unknown) => error)
      expect(remoteErrorOf(failure)).toMatchObject({
        code: 'workbench/request-failed',
        details: { workbenchError: { code: 'INVALID_CASE_ID' } },
      })
      const missing = await service.readFigureSnapshot('utility-model-shell-spring', 'fig-999', signal)
        .catch((error: unknown) => error)
      expect(remoteErrorOf(missing)).toMatchObject({
        code: 'workbench/request-failed',
        details: { workbenchError: { code: 'FIGURE_NOT_FOUND' } },
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
