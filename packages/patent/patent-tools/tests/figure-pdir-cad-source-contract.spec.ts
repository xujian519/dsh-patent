import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type {
  ApprovalReceiptVerifier,
  CadExportFile,
  CadGeometryIdentity,
  CadSourceBundle,
  CadSourceErrorCode,
  CadSourceFile,
  CadSourceProvider,
  CadSourceEvidenceLevel,
  CadSourceScope,
  CaseId,
  DrawingArtifactChain,
  DrawingArtifactEngine,
  DrawingStyleRef,
  FigureId,
  PdirSemantic,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import {
  assertCadSourceBundle,
  assertDrawingArtifact,
  CadSourceError,
  parseCadSourceBundleJson,
  serializeCadSourceBundle,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  assertDrawingArtifactV2,
  buildApprovedDrawingArtifactV2,
  buildDrawingArtifactV2,
  drawingArtifactRef,
  isShadowDrawingArtifact,
} from '../src/figure/artifact.ts'
import type { DrawingArtifactV2BuildInput } from '../src/figure/artifact.ts'
import {
  caseSemanticDigest,
  caseSourceDigest,
  compilePdir,
  figureSourceDigest,
} from '../src/figure/pdir/index.ts'

/**
 * T02：记录来源加入机械 PDIR 后的现有摘要事实。
 *
 * 本文件只固定现有基线。T08 再把 `cad_*` 清单引用纳入单图来源摘要；届时删除
 * 标为“现状”的负向断言并改为目标行为断言，不能反向修改本基线来掩盖变化。
 */

const CASE_ID = 'case:cad-source-contract' as CaseId
const FIGURE_ID = 'fig-cad-source-contract' as FigureId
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

const BUNDLE: SourceContentRef = {
  ref: `cad_source_bundle@${hex('a')}`,
  sha256: hex('a'),
  mediaType: 'application/json',
}

const OTHER_BUNDLE: SourceContentRef = {
  ref: `cad_source_bundle@${hex('d')}`,
  sha256: hex('d'),
  mediaType: 'application/json',
}

const MODEL: SourceContentRef = {
  ref: `figure-sources/${hex('b')}.step`,
  sha256: hex('b'),
  mediaType: 'model/step',
}

const OTHER_MODEL: SourceContentRef = {
  ref: `figure-sources/${hex('e')}.step`,
  sha256: hex('e'),
  mediaType: 'model/step',
}

const APPROVALS: ApprovalReceiptVerifier = {
  verify: request => Promise.resolve({
    receiptRef: request.receiptRef,
    issuer: 'host',
    decision: 'approved',
  }),
}

const RECEIPT_REF = `figure_review@${hex('f')}`

const AUTHORED_SOURCE_FIXTURE: CadSourceBundle = {
  schemaVersion: 1,
  evidenceLevel: 'authored',
  scope: { scopeType: 'case', caseId: 'fixture-case' },
  provider: {
    providerId: 'cad-studio',
    adapterVersion: '0.50.0-fixture',
    kernel: { name: 'FreeCAD', version: '1.1.3' },
  },
  sourceFiles: [{
    role: 'feature_document',
    format: 'FCStd',
    encoding: 'binary',
    nameHint: 'bracket.FCStd',
    content: {
      ref: `figure-sources/${hex('1')}.fcstd`,
      sha256: hex('1'),
      mediaType: 'application/octet-stream',
    },
  }],
  exportFiles: [{
    format: 'STEP',
    unit: 'mm',
    options: { schema: 'AP214' },
    content: {
      ref: `figure-sources/${hex('2')}.step`,
      sha256: hex('2'),
      mediaType: 'model/step',
    },
  }],
  geometryIdentity: { algorithm: 'freecad-shape-summary-v1', value: 'solids=1' },
  limitations: [],
}

/** 编译不访问文件系统的最小机械 PDIR-S。 */
function mechanicalPdir(typeId: 'mechanical.structure' | 'mechanical.assembly'): PdirSemantic {
  const input: Record<string, JsonValue> = typeId === 'mechanical.structure'
    ? { model_path: 'models/part.step', views: ['front'] }
    : { model_paths: ['models/base.step', 'models/cover.step'], views: ['front'] }
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{ figureId: FIGURE_ID, figureNumber: 1, typeId, input }],
  })
}

/** 把不可变来源合并进文档，并可把模型来源挂在首个视图上。 */
function withSources(
  pdir: PdirSemantic,
  documentSources: readonly SourceContentRef[],
  viewModel?: SourceContentRef,
): PdirSemantic {
  const figure = pdir.figures[0]
  if (figure === undefined) throw new Error('fixture must contain one figure')
  return {
    ...pdir,
    document: {
      ...pdir.document,
      sources: [...pdir.document.sources, ...documentSources],
    },
    figures: [{
      ...figure,
      views: viewModel === undefined
        ? figure.views
        : figure.views.map((view, index) => index === 0 ? { ...view, sourceContent: viewModel } : view),
    }],
  }
}

/** 构造 v2 制品输入，不代填任何摘要。 */
function buildInput(
  pdir: PdirSemantic,
  supportingEvidence: readonly SourceContentRef[] = [],
): DrawingArtifactV2BuildInput {
  return {
    pdir,
    figureId: FIGURE_ID,
    styleRef: STYLE_REF,
    engine: ENGINE,
    configDigest: hex('9'),
    ruleVersion: '1',
    chain: CHAIN,
    supportingEvidence,
  }
}

/** 当前实现下可直接观察的四项摘要事实。 */
function matrix(pdir: PdirSemantic) {
  const figure = pdir.figures[0]
  if (figure === undefined) throw new Error('fixture must contain one figure')
  const artifact = buildDrawingArtifactV2(buildInput(pdir))
  return {
    caseSemantic: caseSemanticDigest(pdir),
    caseSource: caseSourceDigest(pdir),
    figureSource: figureSourceDigest(pdir, figure),
    artifact: artifact.digests.artifactDigest,
  }
}

/** T02 同时验证核心公开的类型化读取器可被专利工具消费。 */
function cadSourceSlice(bundle: CadSourceBundle): {
  readonly level: CadSourceEvidenceLevel
  readonly scope: CadSourceScope | undefined
  readonly provider: CadSourceProvider
  readonly sourceFile: CadSourceFile
  readonly exportFile: CadExportFile
  readonly geometryIdentity: CadGeometryIdentity | undefined
} {
  const sourceFile = bundle.sourceFiles[0]
  const exportFile = bundle.exportFiles[0]
  if (sourceFile === undefined || exportFile === undefined) throw new Error('authored fixture requires source and export files')
  return {
    level: bundle.evidenceLevel,
    scope: bundle.scope,
    provider: bundle.provider,
    sourceFile,
    exportFile,
    geometryIdentity: bundle.geometryIdentity,
  }
}

describe('CAD source PDIR contract baseline', () => {
  it('round-trips the authored fixture through the public CAD source reader', () => {
    const text = JSON.stringify(AUTHORED_SOURCE_FIXTURE)
    const bundle = parseCadSourceBundleJson(text)
    const canonical = serializeCadSourceBundle(bundle)
    expect(canonical).toContain('"schemaVersion":1')
    expect(() => { assertCadSourceBundle(bundle) }).not.toThrow()
    expect(cadSourceSlice(bundle)).toMatchObject({
      level: 'authored',
      scope: { scopeType: 'case', caseId: 'fixture-case' },
      provider: { providerId: 'cad-studio', adapterVersion: '0.50.0-fixture' },
      sourceFile: { role: 'feature_document', format: 'FCStd', encoding: 'binary' },
      exportFile: { format: 'STEP', unit: 'mm' },
      geometryIdentity: { algorithm: 'freecad-shape-summary-v1' },
    })

    let code: CadSourceErrorCode | undefined
    try {
      parseCadSourceBundleJson('{')
    } catch (error) {
      if (!(error instanceof CadSourceError)) throw error
      code = error.code
    }
    expect(code).toBe('CAD_SOURCE_INVALID_JSON')
  })

  it.each(['mechanical.structure', 'mechanical.assembly'] as const)(
    '%s keeps the source reference in PDIR and changes semantic/artifact digests',
    async (typeId) => {
      const bare = mechanicalPdir(typeId)
      const withBundle = withSources(bare, [BUNDLE])
      const withBundleAndModel = withSources(bare, [BUNDLE, MODEL], MODEL)

      expect(bare.document.sources).toEqual([])
      expect(withBundle.document.sources).toEqual([BUNDLE])
      expect(withBundleAndModel.document.sources).toEqual([BUNDLE, MODEL])
      expect(withBundleAndModel.figures[0]?.views[0]?.sourceContent).toEqual(MODEL)

      const bareMatrix = matrix(bare)
      const bundleMatrix = matrix(withBundle)
      const fullMatrix = matrix(withBundleAndModel)

      expect(bundleMatrix.caseSemantic).not.toBe(bareMatrix.caseSemantic)
      expect(bundleMatrix.caseSource).not.toBe(bareMatrix.caseSource)
      expect(bundleMatrix.artifact).not.toBe(bareMatrix.artifact)
      // 现状：清单只进入 document.sources 时，单图收集器尚不按 cad_* 命名空间收集。
      expect(bundleMatrix.figureSource).toBe(bareMatrix.figureSource)

      expect(fullMatrix.caseSemantic).not.toBe(bundleMatrix.caseSemantic)
      expect(fullMatrix.figureSource).not.toBe(bundleMatrix.figureSource)
      expect(fullMatrix.artifact).not.toBe(bundleMatrix.artifact)

      const shadow = buildDrawingArtifactV2(buildInput(withBundleAndModel))
      expect(isShadowDrawingArtifact(shadow)).toBe(true)
      expect(() => { assertDrawingArtifact(shadow) }).not.toThrow()
      expect(() => { assertDrawingArtifactV2(shadow) }).not.toThrow()

      const approved = await buildApprovedDrawingArtifactV2(buildInput(withBundleAndModel), {
        caseDir: '/tmp/case-cad-source-contract',
        receiptRef: RECEIPT_REF,
        approvals: APPROVALS,
      })
      expect(isShadowDrawingArtifact(approved)).toBe(false)
      expect(approved.digests.caseSemanticDigest).toBe(fullMatrix.caseSemantic)
      expect(approved.digests.figureSourceDigest).toBe(fullMatrix.figureSource)
      expect(approved.pdir.document.semanticConfirmation).toEqual({
        status: 'approved',
        semanticDigest: fullMatrix.caseSemantic,
        approvalReceiptRef: RECEIPT_REF,
      })
    },
  )

  it('records that a bundle-only change does not yet change figureSourceDigest', () => {
    const bare = mechanicalPdir('mechanical.structure')
    const first = matrix(withSources(bare, [BUNDLE]))
    const second = matrix(withSources(bare, [OTHER_BUNDLE]))

    expect(second.caseSemantic).not.toBe(first.caseSemantic)
    expect(second.caseSource).not.toBe(first.caseSource)
    expect(second.artifact).not.toBe(first.artifact)
    // 现状也是 T08 的待改目标：清单变化必须同时影响单图来源摘要。
    expect(second.figureSource).toBe(first.figureSource)
  })

  it('changes figureSourceDigest when the view model reference changes', () => {
    const bare = mechanicalPdir('mechanical.assembly')
    const first = matrix(withSources(bare, [BUNDLE, MODEL], MODEL))
    const second = matrix(withSources(bare, [BUNDLE, OTHER_MODEL], OTHER_MODEL))

    expect(second.caseSemantic).not.toBe(first.caseSemantic)
    expect(second.figureSource).not.toBe(first.figureSource)
    expect(second.artifact).not.toBe(first.artifact)
  })

  it('keeps supportingEvidence outside artifactDigest while artifactRef still changes', () => {
    const pdir = withSources(mechanicalPdir('mechanical.structure'), [BUNDLE, MODEL], MODEL)
    const withoutEvidence = buildDrawingArtifactV2(buildInput(pdir))
    const withEvidence = buildDrawingArtifactV2(buildInput(pdir, [BUNDLE]))

    expect(withEvidence.supportingEvidence).toEqual([BUNDLE])
    expect(withEvidence.digests.artifactDigest).toBe(withoutEvidence.digests.artifactDigest)
    expect(drawingArtifactRef(withEvidence)).not.toBe(drawingArtifactRef(withoutEvidence))
    expect(() => { assertDrawingArtifactV2(withEvidence) }).not.toThrow()
  })

  it('accepts a binary source digest without encoding the bytes as UTF-8 text', () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0xc3, 0x28])
    const digest = createHash('sha256').update(bytes).digest('hex')
    const binarySource: SourceContentRef = {
      ref: `figure-sources/${digest}.fcstd`,
      sha256: digest,
      mediaType: 'application/octet-stream',
    }
    const pdir = withSources(mechanicalPdir('mechanical.structure'), [binarySource])
    const artifact = buildDrawingArtifactV2(buildInput(pdir))

    expect(binarySource.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(artifact.pdir.document.sources).toContainEqual(binarySource)
    expect(() => { assertDrawingArtifact(artifact) }).not.toThrow()
    expect(() => { assertDrawingArtifactV2(artifact) }).not.toThrow()
  })
})
