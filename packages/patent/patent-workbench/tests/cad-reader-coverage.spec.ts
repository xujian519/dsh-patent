import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase, {
  type Digest,
  type MatterId,
  type OperationId,
  type ProjectId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { ARTIFACT_RECORD_KIND } from '@deepseek-ai/dsh-patent-case-tools'
import {
  WORKBENCH_DTO_V2,
  cadGeometryFactDigest,
  cadReviewThreadDigest,
  canonicalJson,
  recomputeDrawingArtifactDigest,
  serializeCadGeometryFact,
  serializeCadReviewThread,
  sha256Hex,
  type CadGeometryFact,
  type CadReviewThread,
  type CaseId,
  type DrawingArtifact,
  type FigureId,
  type ProjectRef,
  type SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { readCurrentFigurePointerFile } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { WorkbenchCaseReader } from '../src/case-reader.ts'
import { ManagedCadSourceImpactReader } from '../src/cad-source-impact-reader.ts'
import {
  ManagedWorkbenchCaseReader,
  WORKBENCH_PROJECTION_DOMAIN_TYPE,
  type ManagedWorkbenchFigure,
  type ManagedWorkbenchProjection,
} from '../src/managed-case-source.ts'
import type { ProjectCaseSummary, ProjectFigureCaseSnapshot } from '../src/types.ts'
import {
  caseSemanticDigest,
  caseSourceDigest,
  figureSourceDigest,
} from '@deepseek-ai/dsh-patent-tools/figure/engine'
import {
  prepareWorkbenchCaseRoot,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

const CASE = 'utility-model-shell-spring'
const FIGURE = 'fig-1'

type SourceRefJson = { ref: string; sha256: string; mediaType?: string }

type PointerJson = {
  version: 1
  caseId: string
  figureId: string
  figureNumber: number
  panelSuffix?: string
  artifactRef: string
  artifactDigest: string
  sources: {
    input: SourceRefJson
    geometry: SourceRefJson
    svg: SourceRefJson
    specification?: SourceRefJson
  }
}

const tempRoots: string[] = []
const contexts: Context[] = []
let baseRoot: string

beforeAll(async () => {
  baseRoot = mkdtempSync(join(tmpdir(), 'dsh-cad-reader-cov-'))
  await prepareWorkbenchCaseRoot(baseRoot, ['utility-model-shell-spring.json'])
}, 120_000)

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

afterAll(() => {
  rmSync(baseRoot, { recursive: true, force: true })
})

function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

function copyUtilityCase(): { readonly root: string; readonly caseDir: string } {
  const root = tempRoot('dsh-cad-reader-case-')
  const caseDir = join(root, CASE)
  cpSync(join(baseRoot, CASE), caseDir, { recursive: true })
  return { root, caseDir }
}

function writeJson(path: string, value: unknown): void {
  if (existsSync(path)) chmodSync(path, 0o644)
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function readPointer(caseDir: string, filename = 'fig1.json'): PointerJson {
  return JSON.parse(readFileSync(join(caseDir, 'figure-sources', 'current', filename), 'utf8')) as PointerJson
}

function writePointer(caseDir: string, pointer: PointerJson, filename = 'fig1.json'): void {
  writeJson(join(caseDir, 'figure-sources', 'current', filename), pointer)
}

function artifactForPointer(caseDir: string, pointer: PointerJson): DrawingArtifact {
  return JSON.parse(
    readFileSync(join(caseDir, 'artifacts', `${pointer.artifactRef}.json`), 'utf8'),
  ) as DrawingArtifact
}

function finalizeArtifact(artifact: DrawingArtifact): DrawingArtifact {
  const caseSemantic = caseSemanticDigest(artifact.pdir)
  let pdir = artifact.pdir
  const confirmation = pdir.document.semanticConfirmation
  if (confirmation !== undefined && confirmation.semanticDigest !== caseSemantic) {
    pdir = {
      ...pdir,
      document: {
        ...pdir.document,
        semanticConfirmation: { ...confirmation, semanticDigest: caseSemantic },
      },
    }
  }
  const semanticDigest = caseSemanticDigest(pdir)
  const figure = pdir.figures.find(candidate => candidate.id === artifact.figureId)
  if (figure === undefined) throw new Error(`missing pdir figure ${artifact.figureId}`)
  const base: DrawingArtifact = {
    ...artifact,
    pdir,
    digests: {
      ...artifact.digests,
      caseSourceDigest: caseSourceDigest(pdir),
      caseSemanticDigest: semanticDigest,
      figureSourceDigest: figureSourceDigest(pdir, figure),
    },
  }
  return {
    ...base,
    digests: { ...base.digests, artifactDigest: recomputeDrawingArtifactDigest(base) },
  }
}

async function putVariant(
  caseDir: string,
  artifact: DrawingArtifact,
): Promise<{ readonly ref: string; readonly artifact: DrawingArtifact }> {
  const finalized = finalizeArtifact(artifact)
  const stored = await putContentAddressed(caseDir, 'drawing_artifact', canonicalJson(finalized))
  return { ref: stored.ref, artifact: finalized }
}

function withDocumentSources(artifact: DrawingArtifact, extra: readonly SourceContentRef[]): DrawingArtifact {
  return {
    ...artifact,
    pdir: {
      ...artifact.pdir,
      document: {
        ...artifact.pdir.document,
        sources: [...artifact.pdir.document.sources, ...extra],
      },
    },
  }
}

async function writeVariantPointer(
  caseDir: string,
  pointer: PointerJson,
  variant: DrawingArtifact,
): Promise<PointerJson> {
  const stored = await putVariant(caseDir, variant)
  const updated: PointerJson = {
    ...pointer,
    artifactRef: stored.ref,
    artifactDigest: stored.artifact.digests.artifactDigest,
  }
  writePointer(caseDir, updated)
  return updated
}

async function storeThreads(caseDir: string, threads: readonly CadReviewThread[]): Promise<void> {
  for (const thread of threads) {
    await putContentAddressed(caseDir, 'cad_review_thread', serializeCadReviewThread(thread))
  }
}

function seedThread(
  caseId: string,
  threadId: string,
  sourceBundleRef: SourceContentRef,
  at: string,
  seed: string,
  extra: Partial<CadReviewThread> = {},
): CadReviewThread {
  return {
    schemaVersion: 1,
    threadId,
    scope: { scopeType: 'case', caseId },
    componentId: 'shell',
    ruleId: 'feature-position',
    sourceBundleRef,
    status: 'open',
    messages: [{ authorRole: 'reviewer', authorLabel: '代理师', text: `seed-${seed}`, at }],
    attachments: [],
    ...extra,
  }
}

function orderedThreadPair(
  caseId: string,
  threadId: string,
  sourceBundleRef: SourceContentRef,
  earlierAt: string,
  laterAt: string,
  earlierRefSmaller: boolean,
): readonly [CadReviewThread, CadReviewThread] {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    const early = seedThread(caseId, threadId, sourceBundleRef, earlierAt, `early-${String(attempt)}`)
    const late = seedThread(caseId, threadId, sourceBundleRef, laterAt, `late-${String(attempt)}`)
    const earlyDigest = cadReviewThreadDigest(early)
    const lateDigest = cadReviewThreadDigest(late)
    if (earlyDigest === lateDigest) continue
    if ((earlyDigest < lateDigest) === earlierRefSmaller) return [early, late]
  }
  throw new Error('could not construct ordered review thread pair')
}

describe('workbench case reader coverage edges', () => {
  it('resolves verified, malformed, stale-digest, and missing geometry fact sources', async () => {
    const { root, caseDir } = copyUtilityCase()
    const reader = new WorkbenchCaseReader(root, { capabilities: { coverageMatrix: true } })
    const pointer = readPointer(caseDir)
    const artifact = artifactForPointer(caseDir, pointer)

    const fact: CadGeometryFact = {
      schemaVersion: 1,
      kind: 'component_present',
      providerId: 'cad-studio',
      algorithm: { name: 'geometry-query', version: '1' },
      bundleRef: {
        ref: `cad_source_bundle@${'1'.repeat(64)}`,
        sha256: '1'.repeat(64),
        mediaType: 'application/json',
      },
      unit: 'mm',
      evidenceContent: {
        ref: `figure-sources/${'2'.repeat(64)}.json`,
        sha256: '2'.repeat(64),
        mediaType: 'application/json',
      },
      observation: 'observed',
      componentId: 'shell',
    }
    const canonicalFact = serializeCadGeometryFact(fact)
    const factDigest = cadGeometryFactDigest(fact)
    const validRef = `figure-sources/${factDigest}.json`
    writeFileSync(join(caseDir, validRef), canonicalFact, 'utf8')
    const validSource: SourceContentRef = { ref: validRef, sha256: factDigest, mediaType: 'application/json' }

    const prettyFact = JSON.stringify(fact, null, 2)
    const prettySha = sha256Hex(prettyFact)
    const prettyRef = `figure-sources/${prettySha}.json`
    writeFileSync(join(caseDir, prettyRef), prettyFact, 'utf8')
    const prettySource: SourceContentRef = { ref: prettyRef, sha256: prettySha, mediaType: 'application/json' }

    const brokenText = 'not a geometry fact'
    const brokenSha = sha256Hex(brokenText)
    const brokenRef = `figure-sources/${brokenSha}.broken.json`
    writeFileSync(join(caseDir, brokenRef), brokenText, 'utf8')
    const brokenSource: SourceContentRef = { ref: brokenRef, sha256: brokenSha, mediaType: 'application/json' }

    const missingSource: SourceContentRef = {
      ref: `figure-sources/${'0'.repeat(64)}.missing.json`,
      sha256: '0'.repeat(64),
      mediaType: 'application/json',
    }

    writePointer(caseDir, pointer)
    await writeVariantPointer(
      caseDir,
      pointer,
      withDocumentSources(artifact, [validSource, prettySource, brokenSource, missingSource]),
    )

    const spec = artifact.pdir.document.sources[0]
    expect(spec).toBeDefined()
    if (spec === undefined) return
    const refs: readonly SourceContentRef[] = [
      { ref: '', sha256: '0'.repeat(64), mediaType: 'application/json' },
      { ref: spec.ref, sha256: '0'.repeat(64), mediaType: spec.mediaType },
      { ref: spec.ref, sha256: spec.sha256, mediaType: 'image/svg+xml' },
      validSource,
      prettySource,
      brokenSource,
      missingSource,
    ]
    const matrix = await reader.readCoverageMatrix({
      version: WORKBENCH_DTO_V2,
      caseId: CASE as CaseId,
      figureId: FIGURE as FigureId,
      features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2', geometryFactRefs: refs }],
    })
    const geometryFacts = matrix.rows[0]?.geometryFacts ?? []
    expect(geometryFacts).toHaveLength(refs.length)
    expect(geometryFacts.find(item => item.ref.ref === validSource.ref)).toMatchObject({
      kind: 'component_present',
      observation: 'observed',
    })
    expect(geometryFacts.filter(item => item.observation !== 'not_assessed')).toHaveLength(1)
  })

  it('marks current thread sources and omits projections without geometry', async () => {
    const { root, caseDir } = copyUtilityCase()
    const reader = new WorkbenchCaseReader(root)
    const pointer = readPointer(caseDir)
    const artifact = artifactForPointer(caseDir, pointer)

    const bundleSource: SourceContentRef = {
      ref: `cad_source_bundle@${'4'.repeat(64)}`,
      sha256: '4'.repeat(64),
      mediaType: 'application/json',
    }
    const mappingSource: SourceContentRef = {
      ref: `cad_mapping_resolution@${'5'.repeat(64)}`,
      sha256: '5'.repeat(64),
      mediaType: 'application/json',
    }
    const stateSource: SourceContentRef = {
      ref: `cad_state_manifest@${'6'.repeat(64)}`,
      sha256: '6'.repeat(64),
      mediaType: 'application/json',
    }
    const updated = await writeVariantPointer(
      caseDir,
      pointer,
      withDocumentSources(artifact, [bundleSource, mappingSource, stateSource]),
    )
    const missingGeometry: PointerJson = {
      ...updated,
      sources: {
        ...updated.sources,
        geometry: { ref: 'figure-sources/missing.geometry.json', sha256: '0'.repeat(64) },
      },
    }
    writePointer(caseDir, missingGeometry)

    const current = seedThread(CASE, 'thread-current', bundleSource, '2026-12-24T10:00:00.000Z', 'current', {
      mappingRef: mappingSource,
      stateRef: stateSource,
    })
    const [ascEarly, ascLate] = orderedThreadPair(
      CASE,
      'thread-asc',
      bundleSource,
      '2026-12-24T10:00:00.000Z',
      '2026-12-24T11:00:00.000Z',
      true,
    )
    const [descEarly, descLate] = orderedThreadPair(
      CASE,
      'thread-desc',
      bundleSource,
      '2026-12-24T10:00:00.000Z',
      '2026-12-24T11:00:00.000Z',
      false,
    )
    const equalA = seedThread(CASE, 'thread-equal', bundleSource, '2026-12-24T10:00:00.000Z', 'equal-a')
    const equalB = seedThread(CASE, 'thread-equal', bundleSource, '2026-12-24T10:00:00.000Z', 'equal-b')
    await storeThreads(caseDir, [current, ascEarly, ascLate, descEarly, descLate, equalA, equalB])

    const result = await reader.listCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      caseId: CASE as CaseId,
      figureId: FIGURE as FigureId,
    })
    expect(result.threads.map(item => item.thread.threadId).sort()).toEqual([
      'thread-asc',
      'thread-current',
      'thread-desc',
      'thread-equal',
    ])
    const currentView = result.threads.find(item => item.thread.threadId === 'thread-current')
    expect(currentView).toMatchObject({
      sourceStatus: 'current',
      mappingStatus: 'current',
      stateStatus: 'current',
      resolutionStatus: 'not_applicable',
    })
    expect(currentView?.invalidatedScopes).toEqual([])
    expect(currentView?.projections).toEqual([])
  })

  it('marks unverified closed thread resolutions for missing bindings and approval outcomes', async () => {
    const { root, caseDir } = copyUtilityCase()
    const bundleSource: SourceContentRef = {
      ref: `cad_source_bundle@${'7'.repeat(64)}`,
      sha256: '7'.repeat(64),
      mediaType: 'application/json',
    }
    const receiptRef = `figure_review@${'9'.repeat(64)}`
    const noParentKey = seedThread(CASE, 'thread-no-parent-key', bundleSource, '2026-12-24T10:00:00.000Z', 'no-parent-key', {
      status: 'closed',
      resolutionReceiptRef: receiptRef,
    })
    const orphan = seedThread(CASE, 'thread-orphan', bundleSource, '2026-12-24T10:00:00.000Z', 'orphan', {
      status: 'closed',
      resolutionReceiptRef: receiptRef,
      parentRevisionSha256: 'f'.repeat(64),
    })
    const pairThread = (
      threadId: string,
      seed: string,
    ): readonly [CadReviewThread, CadReviewThread] => {
      const parent = seedThread(CASE, threadId, bundleSource, '2026-12-24T10:00:00.000Z', `${seed}-parent`)
      const closed = seedThread(CASE, threadId, bundleSource, '2026-12-24T10:00:00.000Z', `${seed}-parent`, {
        status: 'closed',
        resolutionReceiptRef: receiptRef,
        parentRevisionSha256: cadReviewThreadDigest(parent),
      })
      return [parent, closed]
    }
    const [noApprovalsParent, noApprovalsClosed] = pairThread('thread-no-approvals', 'no-approvals')
    const [rejectedParent, rejectedClosed] = pairThread('thread-rejected', 'rejected')
    const [throwParent, throwClosed] = pairThread('thread-throw', 'throw')
    await storeThreads(caseDir, [
      noParentKey,
      orphan,
      noApprovalsParent,
      noApprovalsClosed,
      rejectedParent,
      rejectedClosed,
      throwParent,
      throwClosed,
    ])

    const request = {
      version: WORKBENCH_DTO_V2,
      caseId: CASE as CaseId,
      figureId: FIGURE as FigureId,
    } as const
    const defaultResult = await new WorkbenchCaseReader(root).listCadSourceReviewThreads(request)
    const byId = new Map(defaultResult.threads.map(item => [item.thread.threadId, item]))
    for (const threadId of [
      'thread-no-parent-key',
      'thread-orphan',
      'thread-no-approvals',
      'thread-rejected',
      'thread-throw',
    ]) {
      expect(byId.get(threadId)?.resolutionStatus).toBe('unverified')
      expect(byId.get(threadId)?.invalidatedScopes).toContain('resolution-receipt')
    }

    const rejectedReader = new WorkbenchCaseReader(root, {
      approvals: {
        verify: async request => ({
          receiptRef: request.receiptRef,
          issuer: 'test-issuer',
          decision: 'rejected',
        }),
      },
    })
    const rejectedResult = await rejectedReader.listCadSourceReviewThreads(request)
    expect(rejectedResult.threads.find(item => item.thread.threadId === 'thread-rejected')?.resolutionStatus)
      .toBe('unverified')

    const throwingReader = new WorkbenchCaseReader(root, {
      approvals: {
        verify: async (request) => {
          if (request.expected.scope === 'evidence-confirmation') {
            throw new Error('verification exploded')
          }
          return { receiptRef: request.receiptRef, issuer: 'test-issuer', decision: 'approved' }
        },
      },
    })
    const throwingResult = await throwingReader.listCadSourceReviewThreads(request)
    expect(throwingResult.threads.find(item => item.thread.threadId === 'thread-throw')?.resolutionStatus)
      .toBe('unverified')
  })

  it('handles review-thread listing and reading failures through protected hooks', async () => {
    class CaseReaderProbe extends WorkbenchCaseReader {
      listReviewRefs(caseDir: string): Promise<readonly string[]> {
        return this.listReviewThreadRefs(caseDir)
      }

      readThread(caseDir: string, ref: string): Promise<CadReviewThread> {
        return this.readReviewThread(caseDir, ref)
      }
    }
    const probe = new CaseReaderProbe()
    const emptyCaseDir = tempRoot('dsh-cad-reader-empty-case-')
    expect(await probe.listReviewRefs(emptyCaseDir)).toEqual([])

    const blockedCaseDir = tempRoot('dsh-cad-reader-blocked-case-')
    writeFileSync(join(blockedCaseDir, 'artifacts'), 'not a directory', 'utf8')
    await expect(probe.listReviewRefs(blockedCaseDir)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const artifactCaseDir = tempRoot('dsh-cad-reader-artifact-case-')
    const wrongName = await putContentAddressed(artifactCaseDir, 'figure_review', '{}')
    await expect(probe.readThread(artifactCaseDir, wrongName.ref)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
    const invalidThread = await putContentAddressed(artifactCaseDir, 'cad_review_thread', 'not a valid thread')
    await expect(probe.readThread(artifactCaseDir, invalidThread.ref)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })

    const { root, caseDir } = copyUtilityCase()
    const bundleSource: SourceContentRef = {
      ref: `cad_source_bundle@${'8'.repeat(64)}`,
      sha256: '8'.repeat(64),
      mediaType: 'application/json',
    }
    await storeThreads(caseDir, [
      seedThread(CASE, 'thread-unsorted', bundleSource, '2026-12-24T10:00:00.000Z', 'unsorted-a'),
      seedThread(CASE, 'thread-unsorted', bundleSource, '2026-12-24T10:00:00.000Z', 'unsorted-b'),
    ])
    class ReversedThreadReader extends WorkbenchCaseReader {
      protected override async listReviewThreadRefs(targetCaseDir: string): Promise<readonly string[]> {
        const refs = await super.listReviewThreadRefs(targetCaseDir)
        return [...refs].reverse()
      }
    }
    const reversed = await new ReversedThreadReader(root).listCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      caseId: CASE as CaseId,
      figureId: FIGURE as FigureId,
    })
    expect(reversed.threads.map(item => item.thread.threadId)).toEqual(['thread-unsorted'])
  })
})

describe('managed cad source impact reader', () => {
  it('lists project-scoped current artifacts and forwards canonical report writes', async () => {
    const matterId = brandString<MatterId>(`matter_${'a'.repeat(32)}`)
    const projectId = brandString<ProjectId>(`project_${'b'.repeat(32)}`)
    const project: ProjectRef = { matterId, projectId }
    const baseReader = new WorkbenchCaseReader(baseRoot)
    const baseSummary = await baseReader.readCaseSummary(CASE)
    const snapshots = new Map<string, ProjectFigureCaseSnapshot>()
    for (const version of baseSummary.currentVersions) {
      const figureId = String(version.figureId)
      snapshots.set(figureId, {
        ...(await baseReader.readFigureSnapshot(CASE, figureId)),
        projectId,
      })
    }
    const projectSummary: ProjectCaseSummary = { ...baseSummary, projectId }
    const reportRef: SourceContentRef = {
      ref: `cad_source_impact@${'c'.repeat(64)}`,
      sha256: 'c'.repeat(64),
      mediaType: 'application/json',
    }
    const seenFigures: string[] = []
    let writtenText: string | undefined
    const impact = new ManagedCadSourceImpactReader({
      reader: {
        readProjectCaseSummary: async (ref) => {
          expect(ref).toBe(project)
          return projectSummary
        },
        readProjectFigureSnapshot: async (ref, figureId) => {
          expect(ref).toBe(project)
          seenFigures.push(figureId)
          const snapshot = snapshots.get(figureId)
          if (snapshot === undefined) throw new Error(`missing test snapshot ${figureId}`)
          return snapshot
        },
      },
      project,
      writeReport: async (canonicalReport) => {
        writtenText = canonicalReport
        return reportRef
      },
    })
    expect(impact.scope).toEqual({
      scopeType: 'project',
      matterId: String(matterId),
      projectId: String(projectId),
    })
    const artifacts = await impact.listCurrentArtifacts()
    expect(seenFigures).toEqual(baseSummary.currentVersions.map(version => String(version.figureId)))
    expect(artifacts).toHaveLength(baseSummary.currentVersions.length)
    for (const artifact of artifacts) {
      const snapshot = snapshots.get(String(artifact.figureId))
      expect(artifact).toEqual({
        scope: impact.scope,
        figureId: snapshot?.figureId,
        figureNumber: snapshot?.figureNumber,
        artifactRef: snapshot?.artifactRef,
        artifactDigest: snapshot?.artifactDigest,
        pdir: snapshot?.pdir.semantic,
      })
    }
    await expect(impact.writeReport('{"canonical":true}')).resolves.toBe(reportRef)
    expect(writtenText).toBe('{"canonical":true}')
  })
})

const UTC = '2026-12-20T00:00:00.000Z'
let operationSequence = 0
const producer = {
  kind: 'service',
  id: 'patent-workbench-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

function operation(matterId: MatterId) {
  operationSequence += 1
  const hex = operationSequence.toString(16).padStart(32, '0')
  return {
    operationId: brandString<OperationId>(`operation_${hex}`),
    requestDigest: `sha256:${hex}${hex}`,
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'case.write',
  }
}

function record(kind: string, body: unknown, createdAt = UTC) {
  return { schemaVersion: 1, kind, createdAt, producer, body }
}

function mediaTypeOf(ref: string): string {
  if (ref.endsWith('.svg')) return 'image/svg+xml'
  if (ref.endsWith('.md')) return 'text/markdown'
  return 'application/json'
}

function listRelativeFiles(directory: string, root = directory): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...listRelativeFiles(path, root))
    else if (entry.isFile()) files.push(relative(root, path).split(sep).join('/'))
  }
  return files.sort()
}

interface IngestedCase {
  readonly context: Context
  readonly matterId: MatterId
  readonly commitDigest: Digest
  readonly patentCase: PatentCase
  readonly host: ReturnType<typeof createCaseHostWriter>
}

async function caseContext(deviceRoot: string, workspaces: readonly string[]): Promise<Context> {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [...workspaces] })
  return context
}

async function putProjectionResource(
  context: Context,
  workspace: string,
  matterId: MatterId,
  projection: unknown,
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId }> {
  const patentCase = context.patentCase
  const host = createCaseHostWriter(patentCase)
  const write = await patentCase.beginOperation(operation(matterId))
  const resourceId = patentCase.createId('resource')
  const revisionId = patentCase.createId('revision')
  await host.putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId,
    scope: 'shared' as const,
    domainType: WORKBENCH_PROJECTION_DOMAIN_TYPE,
    operationId: write.context.operationId,
  }))
  const bytes = new TextEncoder().encode(JSON.stringify(projection))
  const object = await host.putCaseObject(write.context, workspace, bytes)
  await host.putCaseRecord(write.context, workspace, record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: object.digest,
    mediaType: 'application/json',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }))
  return { resourceId, revisionId }
}

async function ingestLegacyCase(
  context: Context,
  workspace: string,
  matterId: MatterId,
): Promise<IngestedCase> {
  const patentCase = context.patentCase
  const host = createCaseHostWriter(patentCase)
  const caseDir = join(baseRoot, CASE)
  const manifest = JSON.parse(readFileSync(join(caseDir, 'workbench-case.json'), 'utf8')) as {
    readonly caseId: string
    readonly title?: string
    readonly applicationType: 'invention' | 'utility_model'
    readonly abstractFigureNumber?: number
  }
  const create = await patentCase.beginOperation(operation(matterId))
  await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'adopted' },
    operationId: create.context.operationId,
  }))

  const fileRevisions: Array<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId }> = []
  const putFile = async (text: string, mediaType: string) => {
    const write = await patentCase.beginOperation(operation(matterId))
    const resourceId = patentCase.createId('resource')
    const revisionId = patentCase.createId('revision')
    await host.putCaseRecord(write.context, workspace, record('case.resource', {
      resourceId,
      scope: 'shared' as const,
      domainType: 'patent-figure',
      operationId: write.context.operationId,
    }))
    const bytes = new TextEncoder().encode(text)
    const object = await host.putCaseObject(write.context, workspace, bytes)
    await host.putCaseRecord(write.context, workspace, record('case.revision', {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType,
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    }))
    const ref = { resourceId, revisionId }
    fileRevisions.push(ref)
    return ref
  }

  const files = listRelativeFiles(caseDir)
  const sourceFiles = files.filter(file => file.startsWith('figure-sources/') && !file.startsWith('figure-sources/current/'))
  const artifactFiles = files.filter(file => /^artifacts\/drawing_artifact@[0-9a-f]{64}\.json$/.test(file))
  const sources: ManagedWorkbenchProjection['sources'][number][] = []
  for (const ref of sourceFiles) {
    const text = readFileSync(join(caseDir, ref), 'utf8')
    const stored = await putFile(text, mediaTypeOf(ref))
    sources.push({
      ref,
      sha256: sha256Hex(text),
      resourceId: stored.resourceId,
      revisionId: stored.revisionId,
    })
  }
  const artifacts: ManagedWorkbenchProjection['artifacts'][number][] = []
  for (const file of artifactFiles) {
    const ref = file.replace(/^artifacts\//, '').replace(/\.json$/, '')
    const text = readFileSync(join(caseDir, file), 'utf8')
    const stored = await putFile(text, 'application/json')
    artifacts.push({ ref, ...stored })
  }
  const receiptRecords: Digest[] = []
  const receiptFiles = files.filter(file => /^artifacts\/figure_review@[0-9a-f]{64}\.json$/.test(file))
  if (receiptFiles.length > 0) {
    const receiptWrite = await patentCase.beginOperation(operation(matterId))
    for (const file of receiptFiles) {
      const ref = file.replace(/^artifacts\//, '').replace(/\.json$/, '')
      const text = readFileSync(join(caseDir, file), 'utf8')
      const bytes = new TextEncoder().encode(text)
      const object = await host.putCaseObject(receiptWrite.context, workspace, bytes)
      const written = await host.putCaseRecord(receiptWrite.context, workspace, record('patent.tools.artifact', {
        registration: 'evidence',
        artifactName: 'figure_review',
        ref,
        digest: ref.slice('figure_review@'.length),
        contentDigest: object.digest,
        bytes: bytes.byteLength,
        mediaType: 'application/json',
        operationId: receiptWrite.context.operationId,
        createdAt: UTC,
      }))
      receiptRecords.push(written.digest)
    }
  }
  const figures: ManagedWorkbenchFigure[] = []
  for (const file of files.filter(file => file.startsWith('figure-sources/current/') && file.endsWith('.json'))) {
    const pointer = await readCurrentFigurePointerFile(join(caseDir, file))
    if (pointer === undefined) continue
    figures.push({
      figureId: pointer.figureId,
      figureNumber: pointer.figureNumber,
      ...(pointer.panelSuffix === undefined ? {} : { panelSuffix: pointer.panelSuffix }),
      artifactRef: pointer.artifactRef,
      artifactDigest: pointer.artifactDigest,
      ...(pointer.deliveryEligible === undefined ? {} : { deliveryEligible: pointer.deliveryEligible }),
      sources: {
        input: pointer.sources.input,
        geometry: pointer.sources.geometry,
        svg: pointer.sources.svg,
        ...(pointer.sources.specification === undefined ? {} : { specification: pointer.sources.specification }),
      },
    })
  }

  const projection: ManagedWorkbenchProjection = {
    schemaVersion: 1,
    legacyCaseId: manifest.caseId,
    applicationType: manifest.applicationType,
    ...(manifest.title === undefined ? {} : { title: manifest.title }),
    ...(manifest.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: manifest.abstractFigureNumber }),
    figures,
    artifacts,
    sources,
  }
  const projectionRef = await putProjectionResource(context, workspace, matterId, projection)
  const commitOperation = await patentCase.beginOperation(operation(matterId))
  const commit = record('case.commit', {
    operationId: commitOperation.context.operationId,
    parentCommitIds: [],
    revisions: [...fileRevisions, projectionRef],
    recordRefs: receiptRecords,
    restrictionGeneration: 0,
  })
  const published = await host.publishCaseCommit(commitOperation.context, workspace, commit)
  return {
    context,
    matterId,
    commitDigest: published.digest,
    patentCase,
    host,
  }
}

async function publishReviewArtifactRecord(
  input: IngestedCase,
  workspace: string,
  text: string,
  digest: string,
): Promise<Digest> {
  const { context, matterId, host } = input
  const { patentCase } = context
  const write = await patentCase.beginOperation(operation(matterId))
  const bytes = new TextEncoder().encode(text)
  const object = await host.putCaseObject(write.context, workspace, bytes)
  const written = await host.putCaseRecord(write.context, workspace, record(ARTIFACT_RECORD_KIND, {
    registration: 'evidence',
    artifactName: 'cad_review_thread',
    ref: `cad_review_thread@${digest}`,
    digest,
    contentDigest: object.digest,
    bytes: bytes.byteLength,
    mediaType: 'application/json',
    operationId: write.context.operationId,
    createdAt: UTC,
  }))
  const commitOperation = await patentCase.beginOperation(operation(matterId))
  const published = await host.publishCaseCommit(commitOperation.context, workspace, record('case.commit', {
    operationId: commitOperation.context.operationId,
    parentCommitIds: [input.commitDigest],
    revisions: [],
    recordRefs: [written.digest],
    restrictionGeneration: 0,
  }))
  return published.digest
}

class ManagedReaderProbe extends ManagedWorkbenchCaseReader {
  listReviewRefs(caseDir: string): Promise<readonly string[]> {
    return this.listReviewThreadRefs(caseDir)
  }

  readThread(caseDir: string, ref: string): Promise<CadReviewThread> {
    return this.readReviewThread(caseDir, ref)
  }
}

describe('managed case reader review thread edge coverage', () => {
  it('rejects missing managed review-thread refs', async () => {
    const workspace = tempRoot('dsh-managed-cov-workspace-')
    const deviceRoot = tempRoot('dsh-managed-cov-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>(`matter_${'d'.repeat(32)}`)
    await ingestLegacyCase(context, workspace, matterId)
    const probe = new ManagedReaderProbe({ patentCase: context.patentCase, workspaceRoot: workspace })
    await expect(probe.readThread(matterId, `cad_review_thread@${'a'.repeat(64)}`)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
  })

  it('rejects managed review-thread records whose content digest does not match', async () => {
    const workspace = tempRoot('dsh-managed-cov-digest-workspace-')
    const deviceRoot = tempRoot('dsh-managed-cov-digest-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>(`matter_${'e'.repeat(32)}`)
    const ingested = await ingestLegacyCase(context, workspace, matterId)
    await publishReviewArtifactRecord(ingested, workspace, 'tampered thread text', 'a'.repeat(64))
    const probe = new ManagedReaderProbe({ patentCase: context.patentCase, workspaceRoot: workspace })
    await expect(probe.listReviewRefs(matterId)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
  })

  it('rejects malformed managed review-thread JSON', async () => {
    const workspace = tempRoot('dsh-managed-cov-json-workspace-')
    const deviceRoot = tempRoot('dsh-managed-cov-json-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>(`matter_${'f'.repeat(32)}`)
    const ingested = await ingestLegacyCase(context, workspace, matterId)
    const text = 'not a valid review thread'
    await publishReviewArtifactRecord(ingested, workspace, text, sha256Hex(text))
    const probe = new ManagedReaderProbe({ patentCase: context.patentCase, workspaceRoot: workspace })
    await expect(probe.listReviewRefs(matterId)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
  })
})
