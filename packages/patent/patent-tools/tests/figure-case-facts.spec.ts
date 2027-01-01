import { describe, expect, it } from 'vitest'
import {
  FigureCapabilityError,
  type AcceptanceArtifactReader,
  type AcceptanceArtifactRequest,
  type ApplicationType,
  type CaseId,
  type Component,
  type ComponentId,
  type DrawingArtifact,
  type DrawingView,
  type EvidenceRef,
  type FigureAcceptanceFile,
  type FigureId,
  type PdirFigure,
  type PdirSemantic,
  type Relation,
  type RelationId,
  type SourceContentRef,
  type VersionedDrawingArtifact,
  type ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { buildDrawingArtifactV2, buildLegacyDrawingArtifact } from '../src/figure/artifact.ts'
import {
  collectCaseReviewFigures,
  collectCaseReviewFiguresFromAcceptance,
  declaredFigureNumbers,
  readFigureCaseFacts,
  reviewFigureFromArtifactSync,
} from '../src/figure/case-facts.ts'

const CASE_ID = 'case-facts' as CaseId

function sourceRef(mediaType: SourceContentRef['mediaType'], name: string): SourceContentRef {
  return { ref: `${name}.dat`, sha256: 'a'.repeat(64), mediaType }
}

function specEvidence(): EvidenceRef {
  return {
    source: 'specification',
    quote: '壳体',
    paragraph: '[0001]',
    documentDigest: 'b'.repeat(64),
    sourceContent: sourceRef('text/plain', 'spec'),
  }
}

function cadEvidence(): EvidenceRef {
  return {
    source: 'cad-model',
    quote: '壳体.step',
    locator: 'body.0',
    documentDigest: 'b'.repeat(64),
    sourceContent: sourceRef('model/step', 'cad'),
  }
}

function drawingEvidence(): EvidenceRef {
  return {
    source: 'drawing',
    quote: '图 1',
    locator: 'view.front',
    documentDigest: 'b'.repeat(64),
    sourceContent: sourceRef('image/svg+xml', 'drawing'),
  }
}

function component(id: string, numeral: string, evidence: readonly EvidenceRef[] = []): Component {
  return {
    id: id as ComponentId,
    name: '壳体',
    numeral,
    kind: 'structure',
    evidence,
  }
}

function relation(id: string, source: string, target: string, evidence: readonly EvidenceRef[] = []): Relation {
  return {
    id: id as RelationId,
    source: source as ComponentId,
    target: target as ComponentId,
    kind: 'connects',
    direction: 'directed',
    evidence,
  }
}

type BuildArtifactOptions = {
  readonly number?: number
  readonly applicationType?: ApplicationType
  readonly typeId?: string
  readonly components?: readonly Component[]
  readonly relations?: readonly Relation[]
  readonly views?: readonly DrawingView[]
  readonly payload?: PdirFigure['payload']
  readonly content?: PdirFigure['content']
  readonly extraNumbers?: readonly number[]
}

function buildArtifact(options: BuildArtifactOptions = {}): DrawingArtifact {
  const number = options.number ?? 1
  const figureId = `fig-${String(number)}` as FigureId
  const components = options.components ?? []
  const relations = options.relations ?? []
  const figure: PdirFigure = {
    id: figureId,
    number,
    typeId: options.typeId ?? 'dot.raw',
    views: options.views ?? [],
    components: components.map(item => item.id),
    relations: relations.map(item => item.id),
    payload: options.payload ?? { version: 1, dot: 'digraph {}' },
    ...(options.content === undefined ? {} : { content: options.content }),
    annotations: [],
    constraints: [],
    issues: [],
  }
  const extraFigures = (options.extraNumbers ?? []).map((extraNumber, index): PdirFigure => ({
    ...figure,
    id: `extra-${String(index)}-${String(extraNumber)}` as FigureId,
    number: extraNumber,
  }))
  const pdir: PdirSemantic = {
    document: {
      version: 1,
      caseId: CASE_ID,
      applicationType: options.applicationType ?? 'invention',
      components,
      relations,
      sources: [],
    },
    figures: [figure, ...extraFigures],
  }
  return buildDrawingArtifactV2({
    pdir,
    figureId,
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    configDigest: 'e'.repeat(64),
    ruleVersion: '1',
    chain: { checkedSvgSha256: 'a'.repeat(64), deliveredSvgSha256: 'a'.repeat(64) },
  })
}

function nonError(message: string): { toString(): string } {
  return { toString: () => message }
}

function acceptanceFile(numbers: readonly number[]): FigureAcceptanceFile {
  return {
    version: 2,
    recordDigest: 'a'.repeat(64),
    generatedBy: { tool: 'verify_patent_figure', version: '1' },
    figures: [],
    case: {
      version: 2,
      scope: 'case',
      caseId: CASE_ID,
      figures: numbers.map(figureNumber => ({
        figureNumber,
        artifactDigest: 'b'.repeat(64),
        recordDigest: 'c'.repeat(64),
      })),
      checks: {} as never,
      summary: '',
    },
  }
}

function artifactResult(
  acceptance: FigureAcceptanceFile,
  artifact: VersionedDrawingArtifact,
): Awaited<ReturnType<AcceptanceArtifactReader['read']>> {
  return {
    acceptanceRef: `figure_acceptance@${'f'.repeat(64)}`,
    acceptance,
    record: {} as never,
    artifactRef: `drawing_artifact@${'d'.repeat(64)}`,
    artifact,
  }
}

describe('case facts', () => {
  it('derives v2 facts with evidence variants and CAD evidence sources', async () => {
    const views: DrawingView[] = [{
      id: 'front' as ViewId,
      kind: 'primary',
      evidence: [drawingEvidence()],
      projection: 'first-angle',
    }]
    const artifact = buildArtifact({
      typeId: 'mechanical.section',
      components: [component('c1', '1', [specEvidence()])],
      relations: [relation('r1', 'c1', 'c1', [cadEvidence()])],
      views,
    })
    const facts = await readFigureCaseFacts('/tmp/case-facts', artifact)
    expect(facts.status).toBe('available')
    if (facts.status !== 'available') throw new Error('expected available facts')
    expect(facts.markEntry).toEqual({
      figureNumber: 1,
      components: [{ refNumber: '1', name: '壳体' }],
      relations: [{ source: '1', target: '1', kind: 'connects', direction: 'directed' }],
    })
    expect(facts.analysis).toEqual({
      figureNumber: 1,
      usable: true,
      components: [{ refNumber: '1' }],
    })
    expect(facts.numerals).toEqual([{ numeral: '1' }])
    expect(facts.figureContent.source).toBe('cad-model')
    expect(facts.figureContent.basis).toEqual([
      'component:c1@[0001]',
      'view:front@view.front',
      'relation:r1@body.0',
    ])
  })

  it('derives vector sources from views or template payloads and defaults to unknown', async () => {
    const viewArtifact = buildArtifact({
      typeId: 'dot.raw',
      views: [{
        id: 'front' as ViewId,
        kind: 'primary',
        evidence: [],
        projection: 'first-angle',
        sourceContent: sourceRef('image/svg+xml', 'view'),
      }],
    })
    const viewFacts = await readFigureCaseFacts('/tmp/case-facts', viewArtifact)
    if (viewFacts.status !== 'available') throw new Error('expected available facts')
    expect(viewFacts.figureContent.source).toBe('vector')

    const payloadArtifact = buildArtifact({
      typeId: 'template.generic',
      payload: {
        version: 1,
        template: 'template',
        sourceContent: sourceRef('image/svg+xml', 'payload'),
      },
    })
    const payloadFacts = await readFigureCaseFacts('/tmp/case-facts', payloadArtifact)
    if (payloadFacts.status !== 'available') throw new Error('expected available facts')
    expect(payloadFacts.figureContent.source).toBe('vector')

    const unknownFacts = await readFigureCaseFacts('/tmp/case-facts', buildArtifact())
    if (unknownFacts.status !== 'available') throw new Error('expected available facts')
    expect(unknownFacts.figureContent.source).toBe('unknown')
  })

  it('passes confirmed utility-model photo exceptions through case facts', async () => {
    const artifact = buildArtifact({
      applicationType: 'utility_model',
      typeId: 'mechanical.section',
      content: {
        content: 'structure',
        source: 'photo',
        purpose: '产品照片',
        photoExceptionConfirmed: true,
      },
    })
    const facts = await readFigureCaseFacts('/tmp/case-facts', artifact)
    if (facts.status !== 'available') throw new Error('expected available facts')
    expect(facts.figureContent.applicationType).toBe('utility_model')
    expect(facts.figureContent.source).toBe('photo')
    expect(facts.figureContent.purpose).toBe('产品照片')
  })

  it('rejects missing figures and figure-number mismatches, and reports legacy and thrown failures', async () => {
    const base = buildArtifact()
    const missing: DrawingArtifact = { ...base, figureId: 'ghost' as FigureId }
    const missingError = await readFigureCaseFacts('/tmp/case-facts', missing).catch((error: unknown) => error)
    expect(missingError).toBeInstanceOf(FigureCapabilityError)
    expect((missingError as FigureCapabilityError).message).toBe('artifact 的 PDIR 中没有图 ghost')

    const mismatch: DrawingArtifact = { ...base, figureNumber: 5 }
    const mismatchError = await readFigureCaseFacts('/tmp/case-facts', mismatch).catch((error: unknown) => error)
    expect(mismatchError).toBeInstanceOf(FigureCapabilityError)
    expect((mismatchError as FigureCapabilityError).message).toBe('artifact 的图号 5 与 PDIR 图节点 1 不一致')
    expect(reviewFigureFromArtifactSync(mismatch)).toEqual({
      figureNumber: 5,
      unavailableReason: '图 5 的图面事实不可用：artifact 的图号 5 与 PDIR 图节点 1 不一致',
    })

    const throwing = { ...base, figureNumber: 7 } as DrawingArtifact
    Object.defineProperty(throwing, 'figureId', {
      get() {
        throw nonError('raw failure')
      },
    })
    expect(reviewFigureFromArtifactSync(throwing)).toEqual({
      figureNumber: 7,
      unavailableReason: '图 7 的图面事实不可用：raw failure',
    })

    const legacy = buildLegacyDrawingArtifact({
      caseId: CASE_ID,
      figureId: 'legacy-1' as FigureId,
      figureNumber: 1,
      inputContent: { ref: 'figure-input.json', sha256: 'a'.repeat(64), mediaType: 'application/json' },
      typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
      styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      figureSourceDigest: 'd'.repeat(64),
      configDigest: 'e'.repeat(64),
      ruleVersion: '1',
      checkedSvgSha256: 'f'.repeat(64),
      deliveredSvgSha256: 'f'.repeat(64),
    })
    const legacyReview = reviewFigureFromArtifactSync(legacy)
    expect(legacyReview.figureNumber).toBe(1)
    expect(legacyReview.unavailableReason).toContain('图 1 的 legacy v1 制品')
  })

  it('reads draft facts from a legacy artifact and rejects a mismatched figure number', async () => {
    const draftFacts = {
      version: 1,
      figureNumber: 1,
      typeId: 'mechanical.section',
      applicationType: 'utility_model',
      numerals: ['1', '2'],
      components: [{ refNumber: '1', name: '壳体' }, { refNumber: '2' }],
      compliance: {},
    }
    const inputText = JSON.stringify({ draftFacts })
    const legacy = buildLegacyDrawingArtifact({
      caseId: CASE_ID,
      figureId: 'legacy-1' as FigureId,
      figureNumber: 1,
      inputContent: { ref: 'figure-input.json', sha256: sha256Hex(inputText), mediaType: 'application/json' },
      typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
      styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      figureSourceDigest: 'd'.repeat(64),
      configDigest: 'e'.repeat(64),
      ruleVersion: '1',
      checkedSvgSha256: 'f'.repeat(64),
      deliveredSvgSha256: 'f'.repeat(64),
    })
    const readSource = async (): Promise<string> => inputText
    const facts = await readFigureCaseFacts('/tmp/case-facts', legacy, readSource)
    expect(facts.status).toBe('available')
    if (facts.status !== 'available') return
    expect(facts.figureNumber).toBe(1)
    expect(facts.numerals).toEqual([{ numeral: '1' }, { numeral: '2' }])
    expect(facts.analysis.components).toEqual([{ refNumber: '1', name: '壳体' }, { refNumber: '2' }])
    expect(facts.markEntry.components).toEqual([{ refNumber: '1', name: '壳体' }, { refNumber: '2', name: '' }])
    expect(facts.figureContent.applicationType).toBe('utility_model')

    const otherFigure = buildLegacyDrawingArtifact({
      caseId: CASE_ID,
      figureId: 'legacy-2' as FigureId,
      figureNumber: 2,
      inputContent: { ref: 'figure-input.json', sha256: sha256Hex(inputText), mediaType: 'application/json' },
      typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
      styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      figureSourceDigest: 'd'.repeat(64),
      configDigest: 'e'.repeat(64),
      ruleVersion: '1',
      checkedSvgSha256: 'f'.repeat(64),
      deliveredSvgSha256: 'f'.repeat(64),
    })
    const error = await readFigureCaseFacts('/tmp/case-facts', otherFigure, async () => inputText).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(FigureCapabilityError)
    expect((error as FigureCapabilityError).message).toContain('draftFacts.figureNumber 1 与 artifact 图号 2 不一致')
  })

  it('collects only positive integer declared figure numbers', () => {
    const artifact = buildArtifact({ extraNumbers: [0, 1.5, 3, 3] })
    expect(declaredFigureNumbers([artifact])).toEqual([1, 3])
  })

  it('collects sorted review figures and records capability and non-Error failures', async () => {
    const first = buildArtifact({ number: 1 })
    const second = buildArtifact({ number: 2 })
    const missing: DrawingArtifact = { ...buildArtifact({ number: 3 }), figureId: 'ghost' as FigureId }
    const throwing = { ...buildArtifact({ number: 4 }) } as DrawingArtifact
    Object.defineProperty(throwing, 'figureId', {
      get() {
        throw nonError('raw failure')
      },
    })
    const result = await collectCaseReviewFigures('/tmp/case-facts', [second, throwing, first, missing])
    expect(result.figures).toEqual([
      { figureNumber: 1, marks: { figureNumber: 1, components: [] } },
      { figureNumber: 2, marks: { figureNumber: 2, components: [] } },
      {
        figureNumber: 3,
        unavailableReason: '图 3 的图面事实不可用：artifact 的 PDIR 中没有图 ghost',
      },
      {
        figureNumber: 4,
        unavailableReason: '图 4 的图面事实不可用：raw failure',
      },
    ])
    expect(result.issues).toEqual([
      {
        code: 'invalid-input',
        check: 'case-checks',
        figureNumber: 3,
        message: '图 3 的图面事实不可用：artifact 的 PDIR 中没有图 ghost',
      },
      {
        code: 'invalid-input',
        check: 'case-checks',
        figureNumber: 4,
        message: '图 4 的图面事实不可用：raw failure',
      },
    ])
  })

  it('collects acceptance records in sorted order and marks declared figures without records', async () => {
    const acceptance = acceptanceFile([2, 1])
    const artifact1 = buildArtifact({ number: 1, extraNumbers: [0, 1.5, 3] })
    const artifact2 = buildArtifact({ number: 2 })
    const calls: number[] = []
    const result = await collectCaseReviewFiguresFromAcceptance({
      caseDir: '/tmp/case-facts',
      acceptanceRef: `figure_acceptance@${'f'.repeat(64)}`,
      acceptance,
      read: async (request: AcceptanceArtifactRequest) => {
        calls.push(request.figureNumber ?? -1)
        return artifactResult(acceptance, request.figureNumber === 1 ? artifact1 : artifact2)
      },
    })
    expect(calls).toEqual([1, 2])
    expect(result.issues).toEqual([])
    expect(result.figures).toEqual([
      { figureNumber: 1, marks: { figureNumber: 1, components: [] } },
      { figureNumber: 2, marks: { figureNumber: 2, components: [] } },
      {
        figureNumber: 3,
        unavailableReason: '图 3 缺少同案的验收记录或 artifact，无法参与整案检查',
      },
    ])
  })

  it('reports duplicate acceptance figure entries once and keeps the first record', async () => {
    const acceptance = acceptanceFile([1, 1])
    const artifact = buildArtifact({ number: 1 })
    const calls: number[] = []
    const result = await collectCaseReviewFiguresFromAcceptance({
      caseDir: '/tmp/case-facts',
      acceptanceRef: `figure_acceptance@${'f'.repeat(64)}`,
      acceptance,
      read: async (request: AcceptanceArtifactRequest) => {
        calls.push(request.figureNumber ?? -1)
        return artifactResult(acceptance, artifact)
      },
    })
    expect(calls).toEqual([1])
    expect(result.figures).toEqual([
      { figureNumber: 1, marks: { figureNumber: 1, components: [] } },
      { figureNumber: 1, unavailableReason: '图 1：验收文件重复登记该图号' },
    ])
    expect(result.issues).toEqual([{
      code: 'invalid-input',
      check: 'case-checks',
      figureNumber: 1,
      message: '图 1：验收文件重复登记该图号',
    }])
  })

  it('reports artifact figure-number mismatches with the capability error code', async () => {
    const acceptance = acceptanceFile([1])
    const artifact = buildArtifact({ number: 2 })
    const message = '图 1 的验收记录或 artifact 不可读：artifact 的图号 2 与验收记录 1 不一致'
    const result = await collectCaseReviewFiguresFromAcceptance({
      caseDir: '/tmp/case-facts',
      acceptanceRef: `figure_acceptance@${'f'.repeat(64)}`,
      acceptance,
      read: async () => artifactResult(acceptance, artifact),
    })
    expect(result.figures).toEqual([{ figureNumber: 1, unavailableReason: message }])
    expect(result.issues).toEqual([{
      code: 'reference-mismatch',
      check: 'case-checks',
      figureNumber: 1,
      message,
    }])
  })

  it('reports non-Error acceptance read failures with the fallback code', async () => {
    const acceptance = acceptanceFile([1])
    const message = '图 1 的验收记录或 artifact 不可读：storage down'
    const result = await collectCaseReviewFiguresFromAcceptance({
      caseDir: '/tmp/case-facts',
      acceptanceRef: `figure_acceptance@${'f'.repeat(64)}`,
      acceptance,
      read: async () => {
        throw nonError('storage down')
      },
    })
    expect(result.figures).toEqual([{ figureNumber: 1, unavailableReason: message }])
    expect(result.issues).toEqual([{
      code: 'artifact-unreadable',
      check: 'case-checks',
      figureNumber: 1,
      message,
    }])
  })
})
