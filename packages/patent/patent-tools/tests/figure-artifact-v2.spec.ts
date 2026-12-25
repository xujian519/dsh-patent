import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type {
  CaseId,
  DrawingArtifact,
  DrawingArtifactChain,
  DrawingArtifactEngine,
  DrawingStyleRef,
  FigureId,
  PdirSemantic,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import {
  assertDrawingArtifact,
  environmentDigest,
  FigureArtifactError,
  recomputeDrawingArtifactDigest,
} from '@deepseek-ai/dsh-patent-core'
import {
  appendArtifactChain,
  assertDrawingArtifactV2,
  buildDrawingArtifactV2,
  buildLegacyDrawingArtifact,
  drawingArtifactRef,
  isShadowDrawingArtifact,
  serializeDrawingArtifactV2,
} from '../src/figure/artifact.ts'
import type { DrawingArtifactV2BuildInput } from '../src/figure/artifact.ts'
import {
  caseSemanticDigest,
  caseSourceDigest,
  compilePdir,
  figureSourceDigest,
  PdirCompileError,
} from '../src/figure/pdir/index.ts'

/** M1-7：v2 影子 artifact 的构造、三份摘要与完整 artifactRef。 */

const CASE_ID = 'case-artifact' as CaseId
const hex = (value: string): string => value.repeat(64)

const STYLE_REF: DrawingStyleRef = {
  id: 'cnipa',
  version: 1,
  digest: hex('c'),
  chain: [],
  overrides: [],
}

const ENGINE: DrawingArtifactEngine = {
  renderer: 'graphviz',
  version: '12.2.1',
  environment: { fontFiles: [], platform: 'darwin' },
}

const CHAIN: DrawingArtifactChain = {
  checkedSvgSha256: hex('1'),
  deliveredSvgSha256: hex('2'),
}

const FLOW_STEPS = [
  { id: 'start', label: '开始', next: ['check'] },
  { id: 'check', label: '成功？', next: [{ id: 'done', label: '是' }, { id: 'start', label: '否' }] },
  { id: 'done', label: '结束', next: [] },
]

/** 编译单图流程图。 */
function flowPdir(
  numerals: Readonly<Record<string, string>> = { start: '100', check: '110' },
): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{
      figureId: 'fig-1' as FigureId,
      figureNumber: 1,
      typeId: 'flowchart',
      input: { figure_type: 'flowchart', numerals, steps: FLOW_STEPS },
    }],
  })
}

/** 两图案件，用于按图 id 选择快照。 */
function twoFigurePdir(): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [
      {
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'flowchart',
        input: { figure_type: 'flowchart', steps: FLOW_STEPS },
      },
      {
        figureId: 'fig-2' as FigureId,
        figureNumber: 2,
        typeId: 'block_diagram',
        input: {
          figure_type: 'block_diagram',
          blocks: [{ id: 'core', label: '处理' }],
          connections: [],
        },
      },
    ],
  })
}

/** 构造完整 v2 输入。 */
function buildInput(overrides: Partial<DrawingArtifactV2BuildInput> = {}): DrawingArtifactV2BuildInput {
  return {
    pdir: flowPdir(),
    figureId: 'fig-1' as FigureId,
    styleRef: STYLE_REF,
    engine: ENGINE,
    configDigest: hex('e'),
    ruleVersion: '1',
    chain: CHAIN,
    ...overrides,
  }
}

/** 构造 v2 artifact。 */
function artifact(overrides: Partial<DrawingArtifactV2BuildInput> = {}): DrawingArtifact {
  return buildDrawingArtifactV2(buildInput(overrides))
}

/** 在文档来源清单上追加引用。 */
function withSources(pdir: PdirSemantic, sources: readonly SourceContentRef[]): PdirSemantic {
  return { ...pdir, document: { ...pdir.document, sources } }
}

describe('DrawingArtifact v2 影子制品', () => {
  it('instantiates a full v2 artifact from PDIR', () => {
    const value = artifact()
    expect(value.version).toBe(2)
    expect(value.caseId).toBe(CASE_ID)
    expect(value.figureId).toBe('fig-1')
    expect(value.figureNumber).toBe(1)
    expect(value.pdir).toEqual(flowPdir())
    expect(value.typeRef).toMatchObject({ id: 'software.flow', version: 1 })
    expect(value.digests.caseSourceDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(value.digests.caseSemanticDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(value.digests.figureSourceDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(value.digests.environmentDigest).toBe(environmentDigest(ENGINE))
    expect(value.digests.artifactDigest).toBe(recomputeDrawingArtifactDigest(value))
    expect(drawingArtifactRef(value)).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
    expect(value.supportingEvidence).toEqual([])
    expect('geometryContent' in value).toBe(false)
    expect(isShadowDrawingArtifact(value)).toBe(true)
    expect(() => { assertDrawingArtifactV2(value) }).not.toThrow()
  })

  it('stays byte-stable for the same PDIR and carries no timestamps', () => {
    const first = artifact()
    const second = artifact()
    expect(second).toEqual(first)
    expect(drawingArtifactRef(second)).toBe(drawingArtifactRef(first))
    const serialized = serializeDrawingArtifactV2(first)
    expect(JSON.parse(serialized.text)).toEqual(first)
    expect(serialized.ref).toBe(drawingArtifactRef(first))
    expect(serialized.text).not.toMatch(/timestamp|createdAt|indexedAt|generatedAt|mtime/i)
  })

  it('changes artifactRef but not artifactDigest when the chain changes', () => {
    const base = artifact()
    const delivered = artifact({ chain: { ...CHAIN, pdfSha256: hex('3') } })
    expect(delivered.digests.artifactDigest).toBe(base.digests.artifactDigest)
    expect(drawingArtifactRef(delivered)).not.toBe(drawingArtifactRef(base))
  })

  it('appends delivery hashes into a new artifactRef while keeping the digest and the old artifact', () => {
    const base = artifact()
    const next = appendArtifactChain(base, { rasterSha256: hex('4'), docxSha256: hex('5') })
    expect(next.digests.artifactDigest).toBe(base.digests.artifactDigest)
    expect(drawingArtifactRef(next)).not.toBe(drawingArtifactRef(base))
    expect(next.chain.rasterSha256).toBe(hex('4'))
    expect(next.chain.docxSha256).toBe(hex('5'))
    expect(base.chain.rasterSha256).toBeUndefined()
    expect(base.chain.docxSha256).toBeUndefined()
    expect(() => { assertDrawingArtifactV2(next) }).not.toThrow()
    expect(() => appendArtifactChain(base, {})).toThrow(/至少需要一项/)
    expect(() => appendArtifactChain(next, { docxSha256: hex('6') })).toThrow(/已存在/)
    expect(() => appendArtifactChain(base, { docxSha256: 'abc' })).toThrow(/64 位/)
  })

  it('selects the requested figure snapshot from a multi-figure case', () => {
    const pdir = twoFigurePdir()
    const second = artifact({ pdir, figureId: 'fig-2' as FigureId })
    expect(second.figureNumber).toBe(2)
    expect(second.typeRef.id).toBe('system.block')
    expect(() => { assertDrawingArtifactV2(second) }).not.toThrow()
  })

  it('rejects a figure id that is absent from PDIR', () => {
    expect(() => artifact({ figureId: 'fig-missing' as FigureId })).toThrow(FigureArtifactError)
    expect(() => artifact({ figureId: 'fig-missing' as FigureId })).toThrow('PDIR 中没有附图 fig-missing')
  })

  it('includes geometry and supporting evidence when provided', () => {
    const geometry: SourceContentRef = {
      ref: 'artifact://pdir-g/1',
      sha256: hex('9'),
      mediaType: 'application/json',
    }
    const evidence: SourceContentRef = {
      ref: 'artifact://hlr/1',
      sha256: hex('8'),
      mediaType: 'image/svg+xml',
    }
    const value = artifact({ geometryContent: geometry, supportingEvidence: [evidence] })
    expect(value.geometryContent).toEqual(geometry)
    expect(value.supportingEvidence).toEqual([evidence])
    expect(() => { assertDrawingArtifactV2(value) }).not.toThrow()
  })

  it('marks artifacts with a semantic confirmation as non-shadow', () => {
    const basePdir = flowPdir()
    const base = artifact({ pdir: basePdir })
    const confirmedPdir: PdirSemantic = {
      ...basePdir,
      document: {
        ...basePdir.document,
        semanticConfirmation: {
          status: 'approved',
          semanticDigest: base.digests.caseSemanticDigest,
          approvalReceiptRef: `figure_review@${hex('a')}`,
        },
      },
    }
    const confirmed = artifact({ pdir: confirmedPdir })
    expect(isShadowDrawingArtifact(confirmed)).toBe(false)
    expect(confirmed.digests.caseSemanticDigest).toBe(base.digests.caseSemanticDigest)
    expect(confirmed.digests.artifactDigest).not.toBe(base.digests.artifactDigest)
  })
})

describe('v2 摘要范围', () => {
  it('sorts and deduplicates the case source list', () => {
    const base = flowPdir()
    const first: SourceContentRef = { ref: 'artifact://a', sha256: hex('a'), mediaType: 'application/json' }
    const second: SourceContentRef = { ref: 'artifact://b', sha256: hex('b'), mediaType: 'text/plain' }
    expect(caseSourceDigest(withSources(base, [first, second])))
      .toBe(caseSourceDigest(withSources(base, [second, first])))
    expect(caseSourceDigest(withSources(base, [first, first])))
      .toBe(caseSourceDigest(withSources(base, [first])))
    const changed = { ...first, sha256: hex('f') }
    expect(caseSourceDigest(withSources(base, [changed]))).not.toBe(caseSourceDigest(withSources(base, [first])))
  })

  it('rejects conflicting duplicate source references', () => {
    const base = flowPdir()
    const source: SourceContentRef = { ref: 'artifact://a', sha256: hex('a'), mediaType: 'application/json' }
    const conflict = { ...source, sha256: hex('f') }
    expect(() => caseSourceDigest(withSources(base, [source, conflict]))).toThrow(PdirCompileError)
    expect(() => caseSourceDigest(withSources(base, [source, conflict]))).toThrow('摘要或媒体类型不一致')
  })

  it('changes the figure source and artifact digests when a numeral changes', () => {
    const base = artifact()
    const changed = artifact({ pdir: flowPdir({ start: '101', check: '110' }) })
    expect(changed.digests.figureSourceDigest).not.toBe(base.digests.figureSourceDigest)
    expect(changed.digests.artifactDigest).not.toBe(base.digests.artifactDigest)
    expect(drawingArtifactRef(changed)).not.toBe(drawingArtifactRef(base))
  })

  it('covers the PDIR snapshot in artifactDigest', () => {
    const base = artifact()
    const figure = base.pdir.figures[0]
    if (figure === undefined) throw new Error('测试夹具缺少图节点')
    const changedPdir: PdirSemantic = {
      ...base.pdir,
      figures: [{
        ...figure,
        issues: [...figure.issues, { code: 'unsupported', message: '新增事项', severity: 'advisory' }],
      }],
    }
    const tampered: DrawingArtifact = { ...base, pdir: changedPdir }
    expect(recomputeDrawingArtifactDigest(tampered)).not.toBe(base.digests.artifactDigest)
  })
})

describe('v2 校验', () => {
  it('rejects identity mismatches and tampered digests', () => {
    const value = artifact()
    const legacy = buildLegacyDrawingArtifact({
      caseId: CASE_ID,
      figureId: 'fig-1' as FigureId,
      figureNumber: 1,
      inputContent: { ref: 'artifact://figure-input/1', sha256: hex('a'), mediaType: 'application/json' },
      typeRef: { id: 'software.flow', version: 1, registryVersion: 1, digest: hex('b') },
      styleRef: STYLE_REF,
      engine: ENGINE,
      figureSourceDigest: hex('d'),
      configDigest: hex('e'),
      ruleVersion: '1',
      checkedSvgSha256: hex('1'),
      deliveredSvgSha256: hex('2'),
    })
    expect(() => { assertDrawingArtifactV2(legacy) }).toThrow('预期 version 2，收到 1')
    expect(() => { assertDrawingArtifactV2({ ...value, caseId: 'other' as CaseId }) })
      .toThrow('artifact.caseId 与 PDIR 文档不一致')
    expect(() => { assertDrawingArtifactV2({ ...value, figureNumber: 9 }) })
      .toThrow('artifact.figureNumber 与 PDIR 图节点不一致')
    expect(() => {
      assertDrawingArtifactV2({ ...value, typeRef: { ...value.typeRef, digest: hex('9') } })
    }).toThrow(/typeRef/)
    expect(() => {
      assertDrawingArtifactV2({ ...value, digests: { ...value.digests, caseSourceDigest: hex('9') } })
    }).toThrow(FigureArtifactError)
    expect(() => {
      assertDrawingArtifactV2({ ...value, digests: { ...value.digests, caseSemanticDigest: hex('9') } })
    }).toThrow(/caseSemanticDigest/)
    expect(() => {
      assertDrawingArtifactV2({ ...value, digests: { ...value.digests, figureSourceDigest: hex('9') } })
    }).toThrow(/figureSourceDigest/)
    expect(() => {
      assertDrawingArtifactV2({ ...value, digests: { ...value.digests, environmentDigest: hex('9') } })
    }).toThrow(/environmentDigest/)
    expect(() => {
      assertDrawingArtifactV2({ ...value, digests: { ...value.digests, artifactDigest: hex('9') } })
    }).toThrow(/artifactDigest/)
  })

  it('keeps retained v1 typeRef artifacts valid and rejects payload or typeRef tampering', () => {
    for (const typeId of ['mechanical.structure', 'mechanical.assembly', 'mechanical.section']) {
      const fixture = JSON.parse(readFileSync(
        new URL(`./fixtures/type-ref-v1/${typeId}.json`, import.meta.url),
        'utf8',
      )) as DrawingArtifact
      expect(fixture.typeRef).toMatchObject({ id: typeId, version: 1, registryVersion: 2 })
      expect(() => { assertDrawingArtifact(fixture) }).not.toThrow()
      expect(() => { assertDrawingArtifactV2(fixture) }).not.toThrow()
      const payloadTampered = structuredClone(fixture)
      const figure = payloadTampered.pdir.figures[0]!
      Reflect.set(figure, 'payload', { ...figure.payload, version: 999 })
      expect(() => { assertDrawingArtifact(payloadTampered) }).toThrow(FigureArtifactError)
      expect(() => { assertDrawingArtifactV2(payloadTampered) }).toThrow(FigureArtifactError)
      expect(() => {
        assertDrawingArtifactV2({ ...fixture, typeRef: { ...fixture.typeRef, digest: hex('9') } })
      }).toThrow(FigureArtifactError)
      expect(() => {
        assertDrawingArtifactV2({ ...fixture, typeRef: { ...fixture.typeRef, version: 9 } })
      }).toThrow(FigureArtifactError)
    }
  })

  it('rejects a self-consistent v1 artifact whose payload only satisfies the current schema', () => {
    const fixture = JSON.parse(readFileSync(
      new URL('./fixtures/type-ref-v1/mechanical.section.json', import.meta.url),
      'utf8',
    )) as DrawingArtifact
    const forged = structuredClone(fixture)
    const figure = forged.pdir.figures[0]!
    if (!('cross_section' in figure.payload)) throw new Error('section fixture missing payload')
    Reflect.set(figure.payload.cross_section.parts[0]!, 'hatch', 'solid')
    Reflect.set(forged.digests, 'caseSourceDigest', caseSourceDigest(forged.pdir))
    Reflect.set(forged.digests, 'caseSemanticDigest', caseSemanticDigest(forged.pdir))
    Reflect.set(forged.digests, 'figureSourceDigest', figureSourceDigest(forged.pdir, figure))
    Reflect.set(forged.digests, 'artifactDigest', recomputeDrawingArtifactDigest(forged))
    expect(() => { assertDrawingArtifact(forged) }).not.toThrow()
    expect(() => { assertDrawingArtifactV2(forged) }).toThrow(FigureArtifactError)
    expect(() => { assertDrawingArtifactV2(forged) }).toThrow(/v1.*schema|schema.*v1/u)
  })

  it('rejects malformed hashes at construction and validation', () => {
    expect(() => artifact({ configDigest: 'abc' })).toThrow(/configDigest/)
    expect(() => artifact({ chain: { ...CHAIN, deliveredSvgSha256: 'abc' } })).toThrow(/deliveredSvgSha256/)
    expect(() => artifact({
      supportingEvidence: [{ ref: 'x', sha256: 'abc', mediaType: 'text/plain' }],
    })).toThrow(/supportingEvidence\.sha256/)
    expect(() => artifact({
      geometryContent: { ref: 'x', sha256: 'abc', mediaType: 'application/json' },
    })).toThrow(/geometryContent\.sha256/)
    const value = artifact()
    expect(() => {
      assertDrawingArtifactV2({ ...value, chain: { ...value.chain, checkedSvgSha256: 'abc' } })
    }).toThrow(/checkedSvgSha256/)
  })
})
