import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalJson,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  AnchorId,
  AnnotationGroupId,
  AnnotationId,
  AnnotationPatch,
  CaseId,
  ComponentId,
  DrawingArtifact,
  FigureId,
  Geometry,
  PdirGeometry,
  PdirSemantic,
  RelationId,
  SourceContentRef,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { putApprovalReceipt, createApprovalReceiptVerifier } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  buildDrawingArtifactV2,
  drawingArtifactRef,
} from '../src/figure/artifact.ts'
import {
  AnnotationBridgeError,
  applyAnnotationPatch,
  assertAnnotationPatch,
  bridgeAnnotationHints,
} from '../src/figure/annotation/bridge.ts'
import {
  buildApprovedPatchedArtifact,
  buildPatchedDrawingArtifact,
  PatchedArtifactError,
  patchedArtifactRef,
} from '../src/figure/annotation/artifact.ts'
import {
  AnnotationRenderError,
  renderAnnotatedFigure,
  renderPdirGeometry,
} from '../src/figure/annotation/render.ts'
import { AnnotationSolveError, solveAnnotationPatch } from '../src/figure/solver/annotation.ts'
import { findSpecLinkFindings } from '../src/figure/annotation/spec-link.ts'
import { caseSemanticDigest } from '../src/figure/pdir/expectation.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import type { ResolvedStyle } from '../src/figure/drawing-style.ts'

/** 标注桥：移动标号、改名、删除标号、改视图名、跨视图与旧 artifact 拒绝。 */

const hex = (value: string): string => value.repeat(64)

const CASE = 'case-annotation' as CaseId
const FIGURE = 'fig-1' as FigureId
const VIEW = 'view:fig-1' as ViewId
const COMPONENT = 'c1' as ComponentId
const ANNOTATION = 'ann:12' as AnnotationId
const GROUP = 'ann-group:12' as AnnotationGroupId
const OTHER_COMPONENT = 'c2' as ComponentId

function styleFor(typeId = 'dot.raw'): ResolvedStyle {
  return resolveDrawingStyle({ office: 'cnipa', typeId })
}

/** Expect a patch to be rejected with a message pattern. */
function expectPatchRejected(
  patch: AnnotationPatch,
  artifact: DrawingArtifact,
  geometry: PdirGeometry,
  pattern: RegExp,
): void {
  expect(() => { assertAnnotationPatch(patch, artifact, geometry) }).toThrow(pattern)
}

function styleRef(style: ResolvedStyle) {
  return {
    id: style.style.id,
    version: style.style.version,
    digest: style.digest,
    chain: style.chain,
    overrides: style.overrides,
  }
}

function buildPdir(options: { readonly confirmation?: boolean; readonly viewName?: string } = {}): PdirSemantic {
  const base: PdirSemantic = {
    document: {
      version: 1,
      caseId: CASE,
      applicationType: 'invention',
      components: [
        { id: COMPONENT, name: '壳体', numeral: '12', kind: 'structure', evidence: [] },
        { id: OTHER_COMPONENT, name: '底座', numeral: '2', kind: 'structure', evidence: [] },
      ],
      relations: [],
      sources: [],
    },
    figures: [{
      id: FIGURE,
      number: 1,
      typeId: 'dot.raw',
      views: [{
        id: VIEW,
        kind: 'primary',
        name: options.viewName ?? '主视图',
        evidence: [],
        projection: 'first-angle',
      }],
      components: [COMPONENT, OTHER_COMPONENT],
      relations: [],
      payload: { version: 1, dot: 'digraph { c1 -> c2 }' },
      annotations: [{
        id: ANNOTATION,
        groupId: GROUP,
        kind: 'numeral',
        target: { kind: 'component', viewId: VIEW, componentId: COMPONENT },
        text: '12',
        evidence: [],
      }],
      constraints: [],
      issues: [],
    }],
  }
  if (options.confirmation !== true) return base
  return {
    document: {
      ...base.document,
      semanticConfirmation: {
        status: 'approved',
        semanticDigest: caseSemanticDigest(base),
        approvalReceiptRef: `figure_review@${hex('a')}`,
      },
    },
    figures: base.figures,
  }
}

function buildGeometry(overrides: Partial<PdirGeometry> = {}): PdirGeometry {
  const outline: Geometry = {
    id: 'component:c1:outline:1',
    owner: { kind: 'component', id: COMPONENT },
    viewId: VIEW,
    role: 'outline',
    shape: {
      kind: 'polyline',
      closed: true,
      points: [
        { xMm: 2, yMm: 2 },
        { xMm: 40, yMm: 2 },
        { xMm: 40, yMm: 20 },
        { xMm: 2, yMm: 20 },
      ],
    },
    appearance: { stylePointer: '/lineWidthsMm/outline' },
  }
  const numeral: Geometry = {
    id: 'annotation:0:numeral:1',
    owner: { kind: 'annotation', id: ANNOTATION },
    viewId: VIEW,
    role: 'numeral',
    shape: { kind: 'text', origin: { xMm: 30, yMm: 5 }, text: '12' },
    appearance: { stylePointer: '/fonts/bodyMm' },
  }
  const leader: Geometry = {
    id: 'annotation:0:leader:1',
    owner: { kind: 'annotation', id: ANNOTATION },
    viewId: VIEW,
    role: 'leader',
    shape: {
      kind: 'line',
      from: { xMm: 10, yMm: 10 },
      to: { xMm: 28, yMm: 6 },
    },
    appearance: { stylePointer: '/lineWidthsMm/thin' },
  }
  return {
    figureId: FIGURE,
    widthMm: 100,
    heightMm: 60,
    elements: [outline, numeral, leader],
    anchors: [
      {
        id: 'anchor:1' as AnchorId,
        viewId: VIEW,
        componentId: COMPONENT,
        point: { xMm: 10, yMm: 10 },
        visibility: 'visible',
        source: 'auto',
      },
      {
        id: 'anchor:2' as AnchorId,
        viewId: VIEW,
        componentId: COMPONENT,
        point: { xMm: 20, yMm: 10 },
        visibility: 'visible',
        source: 'auto',
      },
      {
        id: 'anchor:3' as AnchorId,
        viewId: VIEW,
        componentId: COMPONENT,
        point: { xMm: 25, yMm: 10 },
        visibility: 'occluded',
        source: 'auto',
      },
    ],
    ...overrides,
  }
}

function buildArtifact(style: ResolvedStyle, pdir = buildPdir()) {
  return buildDrawingArtifactV2({
    pdir,
    figureId: FIGURE,
    styleRef: styleRef(style),
    engine: {
      renderer: 'svg-emitter',
      version: '1',
      environment: { fontFiles: [{ family: 'Noto Sans CJK', sha256: hex('f') }], platform: 'darwin' },
    },
    configDigest: hex('e'),
    ruleVersion: '1',
    chain: { checkedSvgSha256: hex('a'), deliveredSvgSha256: hex('a') },
  })
}

function movePatch(artifact: ReturnType<typeof buildArtifact>, anchorId = 'anchor:2'): AnnotationPatch {
  return {
    version: 1,
    artifactRef: drawingArtifactRef(artifact),
    artifactDigest: artifact.digests.artifactDigest,
    ops: [{
      op: 'move-annotation',
      annotationId: ANNOTATION,
      to: { viewId: VIEW, anchorId },
    }],
    unresolved: [],
  }
}

describe('annotation bridge', () => {
  it('bridges an explicit anchor and moves the numeral through the solver', () => {
    const style = styleFor()
    const artifact = buildArtifact(style)
    const geometry = buildGeometry()
    const patch = bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{
        markId: 'mark-12',
        svgSha256: hex('a'),
        annotationId: ANNOTATION,
        anchorId: 'anchor:2',
        px: { x: 300, y: 50 },
      }],
      space: {
        viewBox: { x: 0, y: 0, width: 100, height: 60 },
        widthMm: 100,
        heightMm: 60,
        surfacePx: { width: 500, height: 300 },
      },
    })
    expect(patch.unresolved).toEqual([])
    expect(patch.ops).toHaveLength(1)
    assertAnnotationPatch(patch, artifact, geometry)
    const rendered = renderAnnotatedFigure({ artifact, base: geometry, patch, style })
    const numeral = rendered.geometry.elements.find(element => element.role === 'numeral')
    const leader = rendered.geometry.elements.find(element => element.role === 'leader')
    const outline = rendered.geometry.elements.find(element => element.role === 'outline')
    expect(numeral?.shape).toEqual({ kind: 'text', origin: { xMm: 40, yMm: 5 }, text: '12' })
    expect(leader?.shape).toEqual({
      kind: 'line',
      from: { xMm: 20, yMm: 10 },
      to: { xMm: 38, yMm: 6 },
    })
    expect(outline).toBe(geometry.elements[0])
    expect(rendered.pdir.figures[0]?.annotations[0]?.target).toEqual({
      kind: 'component',
      viewId: VIEW,
      componentId: COMPONENT,
      anchorId: 'anchor:2',
    })
    expect(rendered.svgSha256).toBe(sha256Hex(rendered.svgText))
    expect(rendered.deliveryReceiptEligible).toBe(true)
    expect(rendered.svgText).toContain('x="40" y="5"')
  })

  it('uses a position hint when no anchor is given', () => {
    const style = styleFor()
    const artifact = buildArtifact(style)
    const geometry = buildGeometry()
    const patch = bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{
        markId: 'mark-12',
        svgSha256: hex('a'),
        groupId: GROUP,
        px: { x: 300, y: 50 },
      }],
      space: {
        viewBox: { x: 0, y: 0, width: 100, height: 60 },
        widthMm: 100,
        heightMm: 60,
        surfacePx: { width: 500, height: 300 },
      },
    })
    expect(patch.ops[0]).toMatchObject({
      op: 'move-annotation',
      to: { viewId: VIEW, positionHintMm: { xMm: 60, yMm: 10 } },
    })
    assertAnnotationPatch(patch, artifact, geometry)
  })

  it('renders a position hint end to end and clears an old anchorId', () => {
    const style = styleFor()
    const base = buildPdir()
    const pdir: PdirSemantic = {
      ...base,
      figures: [{
        ...base.figures[0]!,
        annotations: [{
          ...base.figures[0]!.annotations[0]!,
          target: { kind: 'component', viewId: VIEW, componentId: COMPONENT, anchorId: 'anchor:1' as AnchorId },
        }],
      }],
    }
    const artifact = buildArtifact(style, pdir)
    const geometry = buildGeometry()
    const patch = bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{ markId: 'p', svgSha256: hex('a'), annotationId: ANNOTATION, px: { x: 300, y: 50 } }],
      space: {
        viewBox: { x: 0, y: 0, width: 100, height: 60 },
        widthMm: 100,
        heightMm: 60,
        surfacePx: { width: 500, height: 300 },
      },
    })
    expect(patch.ops[0]).toMatchObject({
      op: 'move-annotation',
      to: { viewId: VIEW, positionHintMm: { xMm: 60, yMm: 10 } },
    })
    assertAnnotationPatch(patch, artifact, geometry)
    const rendered = renderAnnotatedFigure({ artifact, base: geometry, patch, style })
    expect(rendered.pdir.figures[0]?.annotations[0]?.target).toEqual({
      kind: 'component',
      viewId: VIEW,
      componentId: COMPONENT,
    })
    expect(rendered.pdir.figures[0]?.annotations[0]?.anchorHintMm).toEqual({ xMm: 60, yMm: 10 })
    expect(rendered.geometry.elements.find(element => element.role === 'numeral')?.shape).toMatchObject({
      kind: 'text',
      origin: { xMm: 60, yMm: 10 },
    })
    // 整组随文字原点 (30,5) → (60,10) 平移 (30,5)，旧 anchor:1 不参与定位。
    expect(rendered.geometry.elements.find(element => element.role === 'leader')?.shape).toEqual({
      kind: 'line',
      from: { xMm: 40, yMm: 15 },
      to: { xMm: 58, yMm: 11 },
    })
  })

  it('records unresolved hints instead of inventing targets', () => {
    const style = styleFor()
    const artifact = buildArtifact(style)
    const geometry = buildGeometry()
    const patch = bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [
        {
          markId: 'occluded',
          svgSha256: hex('a'),
          annotationId: ANNOTATION,
          anchorId: 'anchor:3',
          px: { x: 300, y: 50 },
        },
        {
          markId: 'far-away',
          svgSha256: hex('a'),
          px: { x: 5000, y: 5000 },
        },
      ],
      space: {
        viewBox: { x: 0, y: 0, width: 100, height: 60 },
        widthMm: 100,
        heightMm: 60,
        surfacePx: { width: 500, height: 300 },
      },
    })
    expect(patch.ops).toEqual([])
    expect(patch.unresolved).toEqual([
      { markId: 'occluded', reason: 'anchor-unresolved' },
      { markId: 'far-away', reason: 'group-missing' },
    ])
  })

  it('rejects a stale SVG hash', () => {
    const artifact = buildArtifact(styleFor())
    expect(() => bridgeAnnotationHints({
      artifact,
      geometry: buildGeometry(),
      hints: [{ markId: 'x', svgSha256: hex('b'), px: { x: 1, y: 1 } }],
      space: {
        viewBox: { x: 0, y: 0, width: 100, height: 60 },
        widthMm: 100,
        heightMm: 60,
        surfacePx: { width: 500, height: 300 },
      },
    })).toThrow(AnnotationBridgeError)
  })

  it('rejects a patch bound to another artifact', () => {
    const style = styleFor()
    const artifact = buildArtifact(style)
    const patch = { ...movePatch(artifact), artifactRef: `drawing_artifact@${hex('b')}` }
    expectPatchRejected(patch, artifact, buildGeometry(), /artifactRef/)
    const digestPatch = { ...movePatch(artifact), artifactDigest: hex('c') }
    expectPatchRejected(digestPatch, artifact, buildGeometry(), /artifactDigest/)
  })

  it('rejects cross-view anchors and wrong components', () => {
    const style = styleFor()
    const artifact = buildArtifact(style)
    const geometry = buildGeometry({
      anchors: [
        ...buildGeometry().anchors,
        {
          id: 'anchor:other-view' as AnchorId,
          viewId: 'view:other' as ViewId,
          componentId: COMPONENT,
          point: { xMm: 5, yMm: 5 },
          visibility: 'visible',
          source: 'auto',
        },
        {
          id: 'anchor:other-component' as AnchorId,
          viewId: VIEW,
          componentId: OTHER_COMPONENT,
          point: { xMm: 5, yMm: 5 },
          visibility: 'visible',
          source: 'auto',
        },
      ],
    })
    expectPatchRejected(movePatch(artifact, 'anchor:other-view'), artifact, geometry, /其他视图/)
    expectPatchRejected(movePatch(artifact, 'anchor:other-component'), artifact, geometry, /不属于目标部件/)
    expectPatchRejected(movePatch(artifact, 'anchor:3'), artifact, geometry, /不可见/)
  })

  it('rejects changing the target view and duplicate operations', () => {
    const style = styleFor()
    const artifact = buildArtifact(style)
    const crossView: AnnotationPatch = {
      ...movePatch(artifact),
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: 'view:other' as ViewId, anchorId: 'anchor:2' },
      }],
    }
    expectPatchRejected(crossView, artifact, buildGeometry(), /其他视图/)
    const duplicate: AnnotationPatch = { ...movePatch(artifact), ops: [...movePatch(artifact).ops, ...movePatch(artifact).ops] }
    expectPatchRejected(duplicate, artifact, buildGeometry(), /重复操作/)
  })

  it('rejects unknown components, groups and views', () => {
    const artifact = buildArtifact(styleFor())
    const geometry = buildGeometry()
    const unknownComponent = {
      ...movePatch(artifact),
      ops: [{ op: 'relabel' as const, componentId: 'nope' as ComponentId, name: 'x' }],
    }
    expectPatchRejected(unknownComponent, artifact, geometry, /不在图/)
    const unknownGroup = {
      ...movePatch(artifact),
      ops: [{ op: 'remove-numeral' as const, groupId: 'nope' as AnnotationGroupId }],
    }
    expectPatchRejected(unknownGroup, artifact, geometry, /标注组/)
    const unknownView = {
      ...movePatch(artifact),
      ops: [{ op: 'set-view-name' as const, viewId: 'nope' as ViewId, name: 'x' }],
    }
    expectPatchRejected(unknownView, artifact, geometry, /视图/)
    const emptyName = {
      ...movePatch(artifact),
      ops: [{ op: 'relabel' as const, componentId: COMPONENT, name: '  ' }],
    }
    expectPatchRejected(emptyName, artifact, geometry, /不能为空/)
    const noTarget = {
      ...movePatch(artifact),
      ops: [{ op: 'move-annotation' as const, annotationId: ANNOTATION, to: { viewId: VIEW } }],
    }
    expectPatchRejected(noTarget, artifact, geometry, /anchorId 或 positionHintMm/)
  })

  it('applies relabel, view name and removal to PDIR-S and clears approval', () => {
    const artifact = buildArtifact(styleFor(), buildPdir({ confirmation: true }))
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [
        { op: 'relabel', componentId: COMPONENT, name: '上壳体' },
        { op: 'set-view-name', viewId: VIEW, name: '剖视图' },
      ],
      unresolved: [],
    }
    const pdir = applyAnnotationPatch(artifact.pdir, FIGURE, patch)
    expect(pdir.document.semanticConfirmation).toBeUndefined()
    expect(pdir.document.components.find(component => component.id === COMPONENT)?.name).toBe('上壳体')
    expect(pdir.figures[0]?.views[0]?.name).toBe('剖视图')
    expect(pdir.figures[0]?.annotations.some(annotation => annotation.kind === 'view-name')).toBe(true)
    const renamedAgain = applyAnnotationPatch(pdir, FIGURE, {
      ...patch,
      ops: [{ op: 'set-view-name', viewId: VIEW, name: '又一个视图名' }],
    })
    expect(renamedAgain.figures[0]?.views[0]?.name).toBe('又一个视图名')
    const remove: AnnotationPatch = {
      ...patch,
      ops: [{ op: 'remove-numeral', groupId: GROUP }],
    }
    expect(applyAnnotationPatch(artifact.pdir, FIGURE, remove).figures[0]?.annotations).toEqual([])
    expect(applyAnnotationPatch(artifact.pdir, FIGURE, { ...patch, ops: [] })).toBe(artifact.pdir)
  })
})

describe('annotation render and artifact', () => {
  it('narrow mode only allows text and view-name changes', () => {
    const style = styleFor()
    const artifact = buildArtifact(style)
    const geometry = buildGeometry()
    expect(() => renderAnnotatedFigure({ artifact, base: geometry, patch: movePatch(artifact), style, mode: 'narrow' }))
      .toThrow(/窄 patch/)
    const narrow: AnnotationPatch = {
      ...movePatch(artifact),
      ops: [{ op: 'relabel', componentId: COMPONENT, name: '上壳体' }],
    }
    const rendered = renderAnnotatedFigure({ artifact, base: geometry, patch: narrow, style, mode: 'narrow' })
    expect(rendered.deliveryReceiptEligible).toBe(false)
    expect(rendered.pdir.document.components.find(component => component.id === COMPONENT)?.name).toBe('上壳体')
  })

  it('rejects a style whose digest does not match the artifact', () => {
    const artifact = buildArtifact(styleFor())
    const other = styleFor('mechanical.section')
    expect(() => renderAnnotatedFigure({
      artifact,
      base: buildGeometry(),
      patch: movePatch(artifact),
      style: other,
    })).toThrow(AnnotationRenderError)
  })

  it('builds a new artifact with a new ref and invalidates the old delivery receipt', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-annotation-'))
    try {
      const style = styleFor()
      const artifact = buildArtifact(style)
      const geometry = buildGeometry()
      const rendered = renderAnnotatedFigure({ artifact, base: geometry, patch: movePatch(artifact), style })
      const geometryContent: SourceContentRef = {
        ref: `drawing_artifact@${sha256Hex(rendered.geometryText)}`,
        sha256: sha256Hex(rendered.geometryText),
        mediaType: 'application/json',
      }
      const svgContent: SourceContentRef = {
        ref: `drawing_artifact@${rendered.svgSha256}`,
        sha256: rendered.svgSha256,
        mediaType: 'image/svg+xml',
      }
      const patched = buildPatchedDrawingArtifact({
        source: artifact,
        pdir: rendered.pdir,
        geometryText: rendered.geometryText,
        geometryContent,
        supportingEvidence: [svgContent],
        checkedSvgSha256: rendered.svgSha256,
        deliveredSvgSha256: rendered.svgSha256,
      })
      expect(drawingArtifactRef(patched)).not.toBe(drawingArtifactRef(artifact))
      expect(patched.chain.deliveredSvgSha256).toBe(rendered.svgSha256)
      expect(canonicalJson(patched.pdir)).toContain('"anchorId":"anchor:2"')

      const oldReceipt = await putApprovalReceipt(caseDir, {
        version: 1,
        caseId: CASE,
        scope: 'figure-delivery',
        decision: 'approved',
        reviewer: 'agent',
        reviewedAt: '2026-12-06T00:00:00.000Z',
        issuer: 'host-approval',
        artifactDigest: artifact.digests.artifactDigest,
        semanticDigest: artifact.digests.caseSemanticDigest,
        deliveredSvgSha256: artifact.chain.deliveredSvgSha256,
      })
      const verifier = createApprovalReceiptVerifier({ trustedIssuers: ['host-approval'] })
      await expect(verifier.verify({
        caseDir,
        receiptRef: oldReceipt.receiptRef,
        caseId: CASE,
        expected: {
          scope: 'figure-delivery',
          artifactDigest: patched.digests.artifactDigest,
          semanticDigest: patched.digests.caseSemanticDigest,
          deliveredSvgSha256: patched.chain.deliveredSvgSha256,
        },
      })).rejects.toMatchObject({ code: 'digest-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects mismatched geometry content and missing delivery evidence', () => {
    const style = styleFor()
    const artifact = buildArtifact(style)
    const geometry = buildGeometry()
    const rendered = renderAnnotatedFigure({ artifact, base: geometry, patch: movePatch(artifact), style })
    expect(() => buildPatchedDrawingArtifact({
      source: artifact,
      pdir: rendered.pdir,
      geometryText: rendered.geometryText,
      geometryContent: { ref: 'x', sha256: hex('b'), mediaType: 'application/json' },
      supportingEvidence: [{ ref: 'y', sha256: rendered.svgSha256, mediaType: 'image/svg+xml' }],
      checkedSvgSha256: rendered.svgSha256,
      deliveredSvgSha256: rendered.svgSha256,
    })).toThrow(PatchedArtifactError)
    expect(() => buildPatchedDrawingArtifact({
      source: artifact,
      pdir: rendered.pdir,
      geometryText: rendered.geometryText,
      geometryContent: {
        ref: 'x',
        sha256: sha256Hex(rendered.geometryText),
        mediaType: 'application/json',
      },
      supportingEvidence: [],
      checkedSvgSha256: rendered.svgSha256,
      deliveredSvgSha256: rendered.svgSha256,
    })).toThrow(PatchedArtifactError)
    expect(() => buildPatchedDrawingArtifact({
      source: artifact,
      pdir: { ...rendered.pdir, document: { ...rendered.pdir.document, caseId: 'other' as CaseId } },
      geometryText: rendered.geometryText,
      geometryContent: {
        ref: 'x',
        sha256: sha256Hex(rendered.geometryText),
        mediaType: 'application/json',
      },
      supportingEvidence: [{ ref: 'y', sha256: rendered.svgSha256, mediaType: 'image/svg+xml' }],
      checkedSvgSha256: rendered.svgSha256,
      deliveredSvgSha256: rendered.svgSha256,
    })).toThrow(/案件/)
  })

  it('rejects a missing source figure and a stale semantic confirmation', async () => {
    const style = styleFor()
    const artifact = buildArtifact(style, buildPdir({ confirmation: true }))
    const geometry = buildGeometry()
    const rendered = renderAnnotatedFigure({ artifact, base: geometry, patch: movePatch(artifact), style })
    const confirmation = artifact.pdir.document.semanticConfirmation
    if (confirmation === undefined) throw new Error('缺少语义确认')
    const baseInput = {
      source: artifact,
      pdir: rendered.pdir,
      geometryText: rendered.geometryText,
      geometryContent: {
        ref: 'x',
        sha256: sha256Hex(rendered.geometryText),
        mediaType: 'application/json' as const,
      },
      supportingEvidence: [{ ref: 'y', sha256: rendered.svgSha256, mediaType: 'image/svg+xml' as const }],
      checkedSvgSha256: rendered.svgSha256,
      deliveredSvgSha256: rendered.svgSha256,
    }
    expect(() => buildPatchedDrawingArtifact({
      ...baseInput,
      pdir: { ...rendered.pdir, figures: [] },
    })).toThrow(PatchedArtifactError)
    expect(() => buildPatchedDrawingArtifact({
      ...baseInput,
      pdir: {
        ...rendered.pdir,
        document: {
          ...rendered.pdir.document,
          semanticConfirmation: confirmation,
        },
      },
    })).toThrow(/审批已过期/)
    await expect(buildApprovedPatchedArtifact(baseInput, {
      caseDir: '/tmp/case',
      receiptRef: 'not-a-receipt',
      approvals: { verify: () => Promise.resolve({ receiptRef: '', issuer: 'host', decision: 'approved' }) },
    })).rejects.toThrow(/figure_review@/)
  })
})

describe('specification link findings', () => {
  it('locates missing numerals, extra numerals and name mismatches', () => {
    const pdir = buildPdir()
    const findings = findSpecLinkFindings({
      specification: '# 说明书\n\n## 具体实施方式\n\n底座2固定连接。壳体13与底座2相连。\n',
      pdir,
      figureId: FIGURE,
    })
    const missing = findings.find(finding => finding.kind === 'numeral-missing-in-spec')
    const extra = findings.find(finding => finding.kind === 'numeral-missing-in-figure')
    const reference = findings.find(finding => finding.kind === 'figure-ref-mismatch')
    expect(missing?.locator).toMatchObject({ numeral: '12', figureNumber: 1 })
    expect(extra?.locator).toMatchObject({ numeral: '13', paragraph: '具体实施方式#1' })
    expect(reference?.locator).toMatchObject({ figureNumber: 1 })
  })

  it('reports a name mismatch at the paragraph', () => {
    const findings = findSpecLinkFindings({
      specification: '# 说明书\n\n## 具体实施方式\n\n图1中，上盖12与底座2固定连接。\n',
      pdir: buildPdir(),
      figureId: FIGURE,
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      kind: 'name-mismatch',
      locator: {
        numeral: '12',
        name: '上盖',
        paragraph: '具体实施方式#1',
      },
      severity: 'blocking',
    })
  })

  it('records a repeated same-name mention in one paragraph once', () => {
    const findings = findSpecLinkFindings({
      specification: '# 说明书\n\n## 具体实施方式\n\n壳体12与壳体12相连，底座2固定连接。\n',
      pdir: buildPdir(),
      figureId: FIGURE,
    })
    expect(findings.filter(finding => finding.kind === 'name-mismatch')).toHaveLength(0)
  })

  it('compares every paragraph, not only the first mention of a numeral', () => {
    // 首次命中名称正确、后段写成另一名称：只比首次会把后段的不一致漏掉。
    const findings = findSpecLinkFindings({
      specification: [
        '# 说明书',
        '',
        '## 具体实施方式',
        '',
        '壳体12与底座2固定连接。',
        '',
        '上盖12固定在底座2上。',
      ].join('\n'),
      pdir: buildPdir(),
      figureId: FIGURE,
    })
    const mismatches = findings.filter(finding => finding.kind === 'name-mismatch')
    expect(mismatches).toHaveLength(1)
    expect(mismatches[0]?.locator).toMatchObject({ numeral: '12', name: '上盖', paragraph: '具体实施方式#2' })
  })

  it('reports a duplicate numeral inside the figure instead of silently replacing the first part', () => {
    const base = buildPdir()
    const duplicateId = 'comp-dup' as (typeof base.figures)[number]['components'][number]
    const pdir: PdirSemantic = {
      document: {
        ...base.document,
        components: [...base.document.components, {
          id: duplicateId,
          name: '上盖',
          numeral: '12',
          kind: 'structure',
          evidence: [],
        }],
      },
      figures: base.figures.map(figure => ({
        ...figure,
        components: [...figure.components, duplicateId],
      })),
    }
    const findings = findSpecLinkFindings({
      specification: '# 说明书\n\n## 具体实施方式\n\n壳体12与底座2固定连接。\n',
      pdir,
      figureId: FIGURE,
    })
    expect(findings.find(finding => finding.kind === 'numeral-duplicate-in-figure')?.locator)
      .toMatchObject({ numeral: '12', name: '上盖', figureNumber: 1 })
  })

  it('leaves the specification untouched', () => {
    const specification = '# 说明书\n\n## 具体实施方式\n\n壳体12与底座2固定连接。\n'
    const before = specification
    findSpecLinkFindings({ specification, pdir: buildPdir(), figureId: FIGURE })
    expect(specification).toBe(before)
  })
})

describe('annotation bridge edge cases', () => {
  const space = {
    viewBox: { x: 0, y: 0, width: 100, height: 60 },
    widthMm: 100,
    heightMm: 60,
    surfacePx: { width: 500, height: 300 },
  }

  function withAnnotations(
    annotations: NonNullable<PdirSemantic['figures'][number]>['annotations'],
  ): PdirSemantic {
    const base = buildPdir()
    return {
      ...base,
      figures: [{ ...base.figures[0]!, annotations }],
    }
  }

  it('returns an empty patch for no hints', () => {
    const artifact = buildArtifact(styleFor())
    const patch = bridgeAnnotationHints({ artifact, geometry: buildGeometry(), hints: [], space })
    expect(patch.ops).toEqual([])
    expect(patch.unresolved).toEqual([])
  })

  it('marks duplicate hints as ambiguous', () => {
    const artifact = buildArtifact(styleFor())
    const patch = bridgeAnnotationHints({
      artifact,
      geometry: buildGeometry(),
      hints: [
        { markId: 'a', svgSha256: hex('a'), annotationId: ANNOTATION, px: { x: 300, y: 50 } },
        { markId: 'b', svgSha256: hex('a'), annotationId: ANNOTATION, px: { x: 300, y: 50 } },
      ],
      space,
    })
    expect(patch.ops).toHaveLength(1)
    expect(patch.unresolved).toEqual([{ markId: 'b', reason: 'target-ambiguous' }])
  })

  it('leaves figure and relation targets unresolved', () => {
    const figureAnnotation = {
      id: ANNOTATION,
      groupId: GROUP,
      kind: 'numeral' as const,
      target: { kind: 'figure' as const, figureId: FIGURE },
      text: '12',
      evidence: [],
    }
    const figurePdir = withAnnotations([figureAnnotation])
    const figureArtifact = buildArtifact(styleFor(), figurePdir)
    expect(bridgeAnnotationHints({
      artifact: figureArtifact,
      geometry: buildGeometry(),
      hints: [{ markId: 'f', svgSha256: hex('a'), annotationId: ANNOTATION, px: { x: 300, y: 50 } }],
      space,
    }).unresolved).toEqual([{ markId: 'f', reason: 'anchor-unresolved' }])

    const relationPdir = withAnnotations([{
      ...figureAnnotation,
      target: { kind: 'relation', viewId: VIEW, relationId: 'r1' as RelationId },
    }])
    const relationArtifact = buildArtifact(styleFor(), relationPdir)
    expect(bridgeAnnotationHints({
      artifact: relationArtifact,
      geometry: buildGeometry(),
      hints: [{ markId: 'r', svgSha256: hex('a'), annotationId: ANNOTATION, px: { x: 300, y: 50 } }],
      space,
    }).unresolved).toEqual([{ markId: 'r', reason: 'target-ambiguous' }])
  })

  it('rejects a hint whose view, component or anchor disagree', () => {
    const artifact = buildArtifact(styleFor())
    const geometry = buildGeometry({
      anchors: [
        ...buildGeometry().anchors,
        {
          id: 'anchor:foreign-view' as AnchorId,
          viewId: 'view:foreign' as ViewId,
          componentId: COMPONENT,
          point: { xMm: 1, yMm: 1 },
          visibility: 'visible',
          source: 'auto',
        },
        {
          id: 'anchor:foreign-component' as AnchorId,
          viewId: VIEW,
          componentId: OTHER_COMPONENT,
          point: { xMm: 1, yMm: 1 },
          visibility: 'visible',
          source: 'auto',
        },
      ],
    })
    const base = { markId: 'x', svgSha256: hex('a'), annotationId: ANNOTATION, px: { x: 300, y: 50 } }
    expect(bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{ ...base, viewId: 'view:other' }],
      space,
    }).unresolved[0]?.reason).toBe('target-ambiguous')
    expect(bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{ ...base, componentId: OTHER_COMPONENT }],
      space,
    }).unresolved[0]?.reason).toBe('target-ambiguous')
    expect(bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{ ...base, anchorId: 'missing' }],
      space,
    }).unresolved[0]?.reason).toBe('anchor-unresolved')
    expect(bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{ ...base, anchorId: 'anchor:foreign-view' }],
      space,
    }).unresolved[0]?.reason).toBe('anchor-unresolved')
    expect(bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{ ...base, anchorId: 'anchor:foreign-component' }],
      space,
    }).unresolved[0]?.reason).toBe('anchor-unresolved')
  })

  it('treats a group with multiple annotations as unresolved', () => {
    const base = buildPdir()
    const pdir = withAnnotations([
      base.figures[0]!.annotations[0]!,
      {
        ...base.figures[0]!.annotations[0]!,
        id: 'ann:12b' as AnnotationId,
      },
    ])
    const artifact = buildArtifact(styleFor(), pdir)
    expect(bridgeAnnotationHints({
      artifact,
      geometry: buildGeometry(),
      hints: [{ markId: 'g', svgSha256: hex('a'), groupId: GROUP, px: { x: 300, y: 50 } }],
      space,
    }).unresolved).toEqual([{ markId: 'g', reason: 'target-ambiguous' }])
  })

  it('applies a position hint and ignores figure-target moves', () => {
    const artifact = buildArtifact(styleFor())
    const patch = bridgeAnnotationHints({
      artifact,
      geometry: buildGeometry(),
      hints: [{ markId: 'p', svgSha256: hex('a'), annotationId: ANNOTATION, px: { x: 300, y: 50 } }],
      space,
    })
    const applied = applyAnnotationPatch(artifact.pdir, FIGURE, patch)
    expect(applied.figures[0]?.annotations[0]?.anchorHintMm).toEqual({ xMm: 60, yMm: 10 })

    const figurePdir = withAnnotations([{
      id: ANNOTATION,
      groupId: GROUP,
      kind: 'numeral',
      target: { kind: 'figure', figureId: FIGURE },
      text: '12',
      evidence: [],
    }])
    const figureArtifact = buildArtifact(styleFor(), figurePdir)
    const moveFigure: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(figureArtifact),
      artifactDigest: figureArtifact.digests.artifactDigest,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, positionHintMm: { xMm: 1, yMm: 1 } },
      }],
      unresolved: [],
    }
    expect(applyAnnotationPatch(figureArtifact.pdir, FIGURE, moveFigure).figures[0]?.annotations[0]?.target)
      .toEqual({ kind: 'figure', figureId: FIGURE })
  })

  it('rejects a view-target anchor hint and a move giving both targets', () => {
    const base = buildPdir()
    const viewPdir = withAnnotations([{
      ...base.figures[0]!.annotations[0]!,
      target: { kind: 'view', viewId: VIEW },
    }])
    const viewArtifact = buildArtifact(styleFor(), viewPdir)
    const geometry = buildGeometry()
    const viewPatch = bridgeAnnotationHints({
      artifact: viewArtifact,
      geometry,
      hints: [{ markId: 'v', svgSha256: hex('a'), annotationId: ANNOTATION, anchorId: 'anchor:2', px: { x: 300, y: 50 } }],
      space,
    })
    expect(viewPatch.ops).toEqual([])
    expect(viewPatch.unresolved).toEqual([{ markId: 'v', reason: 'anchor-unresolved' }])
    const directViewPatch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(viewArtifact),
      artifactDigest: viewArtifact.digests.artifactDigest,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, anchorId: 'anchor:2' },
      }],
      unresolved: [],
    }
    expectPatchRejected(directViewPatch, viewArtifact, geometry, /没有部件目标/)
    expect(applyAnnotationPatch(viewPdir, FIGURE, directViewPatch).figures[0]?.annotations[0])
      .toEqual(viewPdir.figures[0]?.annotations[0])

    const artifact = buildArtifact(styleFor())
    const bothPatch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, anchorId: 'anchor:2', positionHintMm: { xMm: 10, yMm: 10 } },
      }],
      unresolved: [],
    }
    expectPatchRejected(bothPatch, artifact, geometry, /只能给出 anchorId 或 positionHintMm 之一/)
  })

  it('replaces a previous position hint when moving by anchor', () => {
    const artifact = buildArtifact(styleFor())
    const hintPatch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, positionHintMm: { xMm: 50, yMm: 20 } },
      }],
      unresolved: [],
    }
    const hinted = applyAnnotationPatch(artifact.pdir, FIGURE, hintPatch)
    expect(hinted.figures[0]?.annotations[0]?.anchorHintMm).toEqual({ xMm: 50, yMm: 20 })
    const anchorPatch: AnnotationPatch = {
      ...hintPatch,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, anchorId: 'anchor:2' },
      }],
    }
    const moved = applyAnnotationPatch(hinted, FIGURE, anchorPatch)
    expect(moved.figures[0]?.annotations[0]?.target).toMatchObject({ anchorId: 'anchor:2' })
    expect(moved.figures[0]?.annotations[0]).not.toHaveProperty('anchorHintMm')
  })

  it('rejects a relabel for a component absent from the document', () => {
    const artifact = buildArtifact(styleFor())
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{ op: 'relabel', componentId: 'missing' as ComponentId, name: 'x' }],
      unresolved: [],
    }
    expect(() => applyAnnotationPatch(artifact.pdir, FIGURE, patch)).toThrow(/不在案件 PDIR/)
  })

  it('updates an existing view-name annotation', () => {
    const base = buildPdir()
    const pdir = withAnnotations([
      ...base.figures[0]!.annotations,
      {
        id: 'annotation:fig-1:view-name' as AnnotationId,
        groupId: 'annotation-group:fig-1:view-name' as AnnotationGroupId,
        kind: 'view-name',
        target: { kind: 'view', viewId: VIEW },
        text: '主视图',
        evidence: [],
      },
    ])
    const artifact = buildArtifact(styleFor(), pdir)
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{ op: 'set-view-name', viewId: VIEW, name: '右视图' }],
      unresolved: [],
    }
    const applied = applyAnnotationPatch(artifact.pdir, FIGURE, patch)
    expect(applied.figures[0]?.annotations.find(annotation => annotation.kind === 'view-name')?.text)
      .toBe('右视图')
    const renamedAgain = applyAnnotationPatch(applied, FIGURE, {
      ...patch,
      ops: [{ op: 'set-view-name', viewId: VIEW, name: '主视图' }],
    })
    expect(renamedAgain.figures[0]?.annotations.find(annotation => annotation.kind === 'view-name')?.text)
      .toBe('主视图')
  })

  it('rejects a set-view-name whose generated id collides with another annotation', () => {
    const base = buildPdir()
    const pdir = withAnnotations([
      ...base.figures[0]!.annotations,
      {
        id: 'annotation:fig-1:view-name:view:fig-1' as AnnotationId,
        groupId: 'annotation-group:fig-1:conflict' as AnnotationGroupId,
        kind: 'text',
        target: { kind: 'figure', figureId: FIGURE },
        text: 'x',
        evidence: [],
      },
    ])
    const artifact = buildArtifact(styleFor(), pdir)
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{ op: 'set-view-name', viewId: VIEW, name: '右视图' }],
      unresolved: [],
    }
    expectPatchRejected(patch, artifact, buildGeometry(), /已被其他标注占用/)
    expect(() => applyAnnotationPatch(artifact.pdir, FIGURE, patch)).toThrow(/已被其他标注占用/)
    const id = 'annotation:fig-1:view-name:view:fig-1' as AnnotationId
    const variants = [
      {
        id,
        groupId: 'annotation-group:fig-1:a' as AnnotationGroupId,
        kind: 'view-name' as const,
        target: { kind: 'figure' as const, figureId: FIGURE },
        text: 'x',
        evidence: [],
      },
      {
        id,
        groupId: 'annotation-group:fig-1:b' as AnnotationGroupId,
        kind: 'view-name' as const,
        target: { kind: 'view' as const, viewId: 'view:other' as ViewId },
        text: 'x',
        evidence: [],
      },
    ]
    for (const variant of variants) {
      const conflicting: PdirSemantic = {
        ...base,
        figures: [{ ...base.figures[0]!, annotations: [...base.figures[0]!.annotations, variant] }],
      }
      expect(() => applyAnnotationPatch(conflicting, FIGURE, patch)).toThrow(/已被其他标注占用/)
    }
  })

  it('rejects a move without an existing annotation and non-finite hints', () => {
    const artifact = buildArtifact(styleFor())
    const missing: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{
        op: 'move-annotation',
        annotationId: 'missing' as AnnotationId,
        to: { viewId: VIEW, anchorId: 'anchor:2' },
      }],
      unresolved: [],
    }
    expectPatchRejected(missing, artifact, buildGeometry(), /不在图/)
    const nonFinite: AnnotationPatch = {
      ...missing,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, positionHintMm: { xMm: Number.NaN, yMm: 1 } },
      }],
    }
    expectPatchRejected(nonFinite, artifact, buildGeometry(), /有限毫米坐标/)
    const outsideCanvas: AnnotationPatch = {
      ...missing,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, positionHintMm: { xMm: 9_999, yMm: 1 } },
      }],
    }
    expectPatchRejected(outsideCanvas, artifact, buildGeometry(), /越出画布/)
  })
})

describe('annotation solver edges', () => {
  function solverPatch(
    artifact: ReturnType<typeof buildArtifact>,
    ops: AnnotationPatch['ops'],
  ): AnnotationPatch {
    return {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops,
      unresolved: [],
    }
  }

  function annotationPdir(text = '12'): PdirSemantic {
    const base = buildPdir()
    return {
      ...base,
      figures: [{
        ...base.figures[0]!,
        annotations: [{ ...base.figures[0]!.annotations[0]!, text }],
      }],
    }
  }

  it('removes a group and keeps other elements', () => {
    const artifact = buildArtifact(styleFor())
    const base = buildGeometry()
    const patch = solverPatch(artifact, [{ op: 'remove-numeral', groupId: GROUP }])
    const geometry = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base,
      patch,
    })
    expect(geometry.elements.map(element => element.role)).toEqual(['outline'])
    expect(geometry.elements[0]).toBe(base.elements[0])
  })

  it('translates polylines and circles owned by the annotation', () => {
    const artifact = buildArtifact(styleFor())
    const base = buildGeometry({
      elements: [
        ...buildGeometry().elements,
        {
          id: 'annotation:0:leader:2',
          owner: { kind: 'annotation', id: ANNOTATION },
          viewId: VIEW,
          role: 'leader',
          shape: { kind: 'polyline', points: [{ xMm: 10, yMm: 10 }, { xMm: 12, yMm: 12 }], closed: false },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
        {
          id: 'annotation:0:decoration:1',
          owner: { kind: 'annotation', id: ANNOTATION },
          viewId: VIEW,
          role: 'decoration',
          shape: { kind: 'circle', center: { xMm: 11, yMm: 11 }, radiusMm: 1 },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
      ],
    })
    const patch = solverPatch(artifact, [{
      op: 'move-annotation',
      annotationId: ANNOTATION,
      to: { viewId: VIEW, anchorId: 'anchor:2' },
    }])
    const geometry = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base,
      patch,
    })
    const polyline = geometry.elements.find(element => element.id === 'annotation:0:leader:2')
    const circle = geometry.elements.find(element => element.id === 'annotation:0:decoration:1')
    expect(polyline?.shape).toMatchObject({ points: [{ xMm: 20, yMm: 10 }, { xMm: 22, yMm: 12 }] })
    expect(circle?.shape).toMatchObject({ center: { xMm: 21, yMm: 11 } })
  })

  it('falls back to the text origin when no leader exists', () => {
    const artifact = buildArtifact(styleFor())
    const base = buildGeometry({
      elements: buildGeometry().elements.filter(element => element.role !== 'leader'),
    })
    const patch = solverPatch(artifact, [{
      op: 'move-annotation',
      annotationId: ANNOTATION,
      to: { viewId: VIEW, anchorId: 'anchor:2' },
    }])
    const geometry = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base,
      patch,
    })
    expect(geometry.elements.find(element => element.role === 'numeral')?.shape)
      .toMatchObject({ origin: { xMm: 20, yMm: 10 } })
  })

  it('lands the numeral on the position hint instead of shifting the group by the leader', () => {
    const artifact = buildArtifact(styleFor())
    const base = buildGeometry()
    const patch = solverPatch(artifact, [{
      op: 'move-annotation',
      annotationId: ANNOTATION,
      to: { viewId: VIEW, positionHintMm: { xMm: 50, yMm: 20 } },
    }])
    const geometry = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base,
      patch,
    })
    // 默认文字原点 (30,5)、引线起点 (10,10)：按文字对齐后引线随整组移动 (20,15)。
    expect(geometry.elements.find(element => element.role === 'numeral')?.shape)
      .toMatchObject({ origin: { xMm: 50, yMm: 20 } })
    expect(geometry.elements.find(element => element.role === 'leader')?.shape)
      .toMatchObject({ from: { xMm: 30, yMm: 25 } })
  })

  it('lands a position hint even when the stored target still carries an old anchorId', () => {
    const artifact = buildArtifact(styleFor())
    const base = buildPdir()
    const pdir: PdirSemantic = {
      ...artifact.pdir,
      figures: [{
        ...artifact.pdir.figures[0]!,
        annotations: [{
          ...base.figures[0]!.annotations[0]!,
          target: { kind: 'component', viewId: VIEW, componentId: COMPONENT, anchorId: 'anchor:1' as AnchorId },
        }],
      }],
    }
    const patch = solverPatch(artifact, [{
      op: 'move-annotation',
      annotationId: ANNOTATION,
      to: { viewId: VIEW, positionHintMm: { xMm: 50, yMm: 20 } },
    }])
    const geometry = solveAnnotationPatch({
      sourcePdir: pdir,
      pdir,
      figureId: FIGURE,
      base: buildGeometry(),
      patch,
    })
    expect(geometry.elements.find(element => element.role === 'numeral')?.shape)
      .toMatchObject({ origin: { xMm: 50, yMm: 20 } })
  })

  it('syncs changed annotation text without moving geometry', () => {
    const base = buildPdir()
    const artifact = buildArtifact(styleFor(), base)
    const textPdir = annotationPdir('99')
    const patch = solverPatch(artifact, [])
    const geometry = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: textPdir,
      figureId: FIGURE,
      base: buildGeometry(),
      patch,
    })
    expect(geometry.elements.find(element => element.role === 'numeral')?.shape)
      .toMatchObject({ text: '99' })
  })

  it('reports missing annotations, geometry, anchors and targets', () => {
    const artifact = buildArtifact(styleFor())
    const missingAnnotation = solverPatch(artifact, [{
      op: 'move-annotation',
      annotationId: 'missing' as AnnotationId,
      to: { viewId: VIEW, anchorId: 'anchor:2' },
    }])
    expect(() => solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: artifact.pdir,
      figureId: FIGURE,
      base: buildGeometry(),
      patch: missingAnnotation,
    })).toThrow(AnnotationSolveError)

    const noElements = buildGeometry({ elements: [buildGeometry().elements[0]!] })
    expect(() => solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: artifact.pdir,
      figureId: FIGURE,
      base: noElements,
      patch: solverPatch(artifact, [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, anchorId: 'anchor:2' },
      }]),
    })).toThrow(/没有图元/)

    const missingAnchor = annotationPdir()
    const missingAnchorPdir: PdirSemantic = {
      ...missingAnchor,
      figures: [{
        ...missingAnchor.figures[0]!,
        annotations: [{
          ...missingAnchor.figures[0]!.annotations[0]!,
          target: { kind: 'component', viewId: VIEW, componentId: COMPONENT, anchorId: 'anchor:missing' as AnchorId },
        }],
      }],
    }
    expect(() => solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: missingAnchorPdir,
      figureId: FIGURE,
      base: buildGeometry(),
      patch: solverPatch(artifact, [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, anchorId: 'anchor:2' },
      }]),
    })).toThrow(/目标锚点/)

    const occludedPdir: PdirSemantic = {
      ...missingAnchor,
      figures: [{
        ...missingAnchor.figures[0]!,
        annotations: [{
          ...missingAnchor.figures[0]!.annotations[0]!,
          target: { kind: 'component', viewId: VIEW, componentId: COMPONENT, anchorId: 'anchor:3' as AnchorId },
        }],
      }],
    }
    expect(() => solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: occludedPdir,
      figureId: FIGURE,
      base: buildGeometry(),
      patch: solverPatch(artifact, [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, anchorId: 'anchor:3' },
      }]),
    })).toThrow(/不可见/)

    const noTargetPdir: PdirSemantic = {
      ...missingAnchor,
      figures: [{
        ...missingAnchor.figures[0]!,
        annotations: [{
          ...missingAnchor.figures[0]!.annotations[0]!,
          target: { kind: 'component', viewId: VIEW, componentId: COMPONENT },
        }],
      }],
    }
    expect(() => solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: noTargetPdir,
      figureId: FIGURE,
      base: buildGeometry(),
      patch: solverPatch(artifact, [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW },
      }]),
    })).toThrow(/没有锚点或位置提示/)
  })

  it('rejects paths and owned groups without an origin', () => {
    const artifact = buildArtifact(styleFor())
    const pathBase = buildGeometry({
      elements: [
        buildGeometry().elements[0]!,
        {
          id: 'annotation:0:path:1',
          owner: { kind: 'annotation', id: ANNOTATION },
          viewId: VIEW,
          role: 'decoration',
          shape: { kind: 'path', d: 'M 0 0 L 1 1' },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
      ],
    })
    const patch = solverPatch(artifact, [{
      op: 'move-annotation',
      annotationId: ANNOTATION,
      to: { viewId: VIEW, anchorId: 'anchor:2' },
    }])
    expect(() => solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base: pathBase,
      patch,
    })).toThrow(/没有可平移的原点/)

    const unsupported = buildGeometry({
      elements: [
        buildGeometry().elements[0]!,
        buildGeometry().elements[1]!,
        {
          id: 'annotation:0:path:2',
          owner: { kind: 'annotation', id: ANNOTATION },
          viewId: VIEW,
          role: 'decoration',
          shape: { kind: 'path', d: 'M 0 0 L 1 1' },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
      ],
    })
    expect(() => solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base: unsupported,
      patch,
    })).toThrow(/不能是 path/)

    const rawUnsupported = buildGeometry({
      elements: [
        buildGeometry().elements[0]!,
        buildGeometry().elements[1]!,
        {
          id: 'annotation:0:raw:2',
          owner: { kind: 'annotation', id: ANNOTATION },
          viewId: VIEW,
          role: 'decoration',
          shape: { kind: 'raw', svg: '<rect width="1" height="1"/>' },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
      ],
    })
    expect(() => solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base: rawUnsupported,
      patch,
    })).toThrow(/不透明 SVG 片段/)
  })

  it('moves a leader-only group from the leader start when no text element exists', () => {
    const artifact = buildArtifact(styleFor())
    const leaderOnly = buildGeometry({
      elements: [{
        id: 'annotation:0:leader:1',
        owner: { kind: 'annotation', id: ANNOTATION },
        viewId: VIEW,
        role: 'leader',
        shape: { kind: 'line', from: { xMm: 10, yMm: 10 }, to: { xMm: 20, yMm: 20 } },
        appearance: { stylePointer: '/lineWidthsMm/thin' },
      }],
    })
    const patch = solverPatch(artifact, [{
      op: 'move-annotation',
      annotationId: ANNOTATION,
      to: { viewId: VIEW, positionHintMm: { xMm: 50, yMm: 50 } },
    }])
    const solved = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base: leaderOnly,
      patch,
    })
    const moved = solved.elements.find(element => element.owner.kind === 'annotation')
    expect(moved?.shape).toMatchObject({ kind: 'line', from: { xMm: 50, yMm: 50 }, to: { xMm: 60, yMm: 60 } })
  })
})

describe('annotation render edges', () => {
  function renderFigure() {
    const base = buildPdir()
    return base.figures[0]!
  }

  it('serializes all shape kinds', () => {
    const svgText = renderPdirGeometry({
      figureId: FIGURE,
      widthMm: 20,
      heightMm: 10,
      elements: [
        {
          id: 'e1',
          owner: { kind: 'figure', id: FIGURE },
          role: 'decoration',
          shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
        {
          id: 'e2',
          owner: { kind: 'figure', id: FIGURE },
          role: 'decoration',
          hatchGroup: 0,
          shape: { kind: 'polyline', points: [{ xMm: 0, yMm: 0 }, { xMm: 1, yMm: 1 }], closed: false },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
        {
          id: 'e3',
          owner: { kind: 'figure', id: FIGURE },
          role: 'decoration',
          shape: { kind: 'circle', center: { xMm: 1, yMm: 1 }, radiusMm: 1 },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
        {
          id: 'e4',
          owner: { kind: 'figure', id: FIGURE },
          role: 'decoration',
          shape: { kind: 'path', d: 'M 0 0 L 1 1' },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
        {
          id: 'e5',
          owner: { kind: 'figure', id: FIGURE },
          role: 'decoration',
          shape: { kind: 'raw', svg: '<rect width="1" height="1"/>' },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
      ],
      anchors: [],
    }, renderFigure(), styleFor().style)
    expect(svgText).toContain('<line')
    expect(svgText).toContain('<polyline')
    expect(svgText).toContain('data-dsh-hatch-group="0"')
    expect(svgText).toContain('<circle')
    expect(svgText).toContain('<path')
    expect(svgText).toContain('<rect width="1" height="1"/>')
  })

  it('serializes typed presentation attributes and omits hidden elements', () => {
    const figure = renderFigure()
    const base = {
      owner: { kind: 'figure' as const, id: FIGURE },
      appearance: { stylePointer: '/lineWidthsMm/thin' },
      visibility: 'visible' as const,
    }
    const svgText = renderPdirGeometry({
      version: 2,
      figureId: FIGURE,
      widthMm: 20,
      heightMm: 10,
      elements: [
        {
          ...base,
          id: 'solid',
          role: 'symbol',
          fill: 'solid',
          lineStyle: 'none',
          shape: { kind: 'circle', center: { xMm: 2, yMm: 2 }, radiusMm: 1 },
        },
        {
          ...base,
          id: 'dashed',
          role: 'edge',
          fill: 'none',
          lineStyle: 'dashed',
          shape: { kind: 'line', from: { xMm: 0, yMm: 3 }, to: { xMm: 5, yMm: 3 } },
        },
        {
          ...base,
          id: 'dotted',
          role: 'edge',
          fill: 'none',
          lineStyle: 'dotted',
          shape: { kind: 'line', from: { xMm: 0, yMm: 4 }, to: { xMm: 5, yMm: 4 } },
        },
        {
          ...base,
          id: 'dash-dot',
          role: 'centerline',
          fill: 'none',
          lineStyle: 'dash-dot',
          shape: { kind: 'line', from: { xMm: 0, yMm: 5 }, to: { xMm: 5, yMm: 5 } },
        },
        {
          ...base,
          id: 'hollow',
          role: 'outline',
          fill: 'none',
          lineStyle: 'solid',
          shape: {
            kind: 'polyline',
            points: [{ xMm: 6, yMm: 0 }, { xMm: 8, yMm: 0 }, { xMm: 8, yMm: 2 }],
            closed: true,
          },
        },
        {
          ...base,
          id: 'label',
          role: 'numeral',
          fill: 'solid',
          lineStyle: 'none',
          textAnchor: 'middle',
          textDirection: 'vertical-up',
          appearance: { stylePointer: '/fonts/bodyMm' },
          shape: { kind: 'text', origin: { xMm: 10, yMm: 8 }, text: '中文' },
        },
        {
          ...base,
          id: 'hidden',
          role: 'outline',
          fill: 'solid',
          lineStyle: 'none',
          visibility: 'hidden',
          shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
        },
      ],
      anchors: [],
    }, figure, styleFor().style)
    expect(svgText).toContain('<circle cx="2" cy="2" r="1" fill="#000000" stroke="none"')
    expect(svgText).toContain('fill="none" stroke="#000000" stroke-dasharray="1.5 1"')
    expect(svgText).toContain('fill="none" stroke="#000000" stroke-dasharray="0.5 1"')
    expect(svgText).toContain('fill="none" stroke="#000000" stroke-dasharray="8 2 0.4 2"')
    expect(svgText).toContain('<polygon points="6,0 8,0 8,2" fill="none" stroke="#000000"')
    expect(svgText).toContain('text-anchor="middle" transform="rotate(-90 10 8)"')
    expect(svgText).not.toContain('x1="0" y1="0" x2="1" y2="1"')
  })

  it('keeps legacy geometry rendering without fabricated attributes', () => {
    const figure = renderFigure()
    const svgText = renderPdirGeometry({
      figureId: FIGURE,
      widthMm: 20,
      heightMm: 10,
      elements: [
        {
          id: 'legacy-line',
          owner: { kind: 'figure', id: FIGURE },
          role: 'outline',
          shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
        {
          id: 'legacy-text',
          owner: { kind: 'figure', id: FIGURE },
          role: 'caption',
          shape: { kind: 'text', origin: { xMm: 3, yMm: 4 }, text: '图1' },
          appearance: { stylePointer: '/fonts/captionMm' },
        },
      ],
      anchors: [],
    }, figure, styleFor().style)
    expect(svgText).toContain('fill="none" stroke="#000000" stroke-width="0.25" data-dsh-role="outline"')
    expect(svgText).not.toContain('stroke-dasharray')
    expect(svgText).toContain('<text x="3" y="4" fill="#000000" stroke="none"')
    expect(svgText).not.toContain('text-anchor')
    expect(svgText).not.toContain('transform="rotate')
  })

  it('rejects invalid style pointers', () => {
    const figure = renderFigure()
    const element = {
      id: 'e1',
      owner: { kind: 'figure' as const, id: FIGURE },
      role: 'decoration' as const,
      shape: { kind: 'line' as const, from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
      appearance: { stylePointer: 'fonts/bodyMm' },
    }
    expect(() => renderPdirGeometry(
      { figureId: FIGURE, widthMm: 2, heightMm: 2, elements: [element], anchors: [] },
      figure,
      styleFor().style,
    )).toThrow(/必须以 \//)
    for (const pointer of ['/fonts/missing', '/fonts', '/fonts/bodyMm/nested', '/lineWidthsMm']) {
      expect(() => renderPdirGeometry({
        figureId: FIGURE,
        widthMm: 2,
        heightMm: 2,
        elements: [{ ...element, appearance: { stylePointer: pointer } }],
        anchors: [],
      }, figure, styleFor().style)).toThrow(AnnotationRenderError)
    }
  })
})

describe('patched artifact approval', () => {
  it('reissues semantic approval and exposes the new ref', async () => {
    const style = styleFor()
    const artifact = buildArtifact(style)
    const geometry = buildGeometry()
    const rendered = renderAnnotatedFigure({ artifact, base: geometry, patch: movePatch(artifact), style })
    const geometryContent: SourceContentRef = {
      ref: 'geometry.json',
      sha256: sha256Hex(rendered.geometryText),
      mediaType: 'application/json',
    }
    const svgContent: SourceContentRef = {
      ref: 'figure.svg',
      sha256: rendered.svgSha256,
      mediaType: 'image/svg+xml',
    }
    const receiptRef = `figure_review@${hex('a')}`
    const approved = await buildApprovedPatchedArtifact({
      source: artifact,
      pdir: rendered.pdir,
      geometryText: rendered.geometryText,
      geometryContent,
      supportingEvidence: [svgContent],
      checkedSvgSha256: rendered.svgSha256,
      deliveredSvgSha256: rendered.svgSha256,
    }, {
      caseDir: '/tmp/case',
      receiptRef,
      approvals: {
        verify: () => Promise.resolve({ receiptRef, issuer: 'host', decision: 'approved' }),
      },
    })
    expect(approved.pdir.document.semanticConfirmation?.approvalReceiptRef).toBe(receiptRef)
    expect(patchedArtifactRef(approved)).toBe(drawingArtifactRef(approved))
  })
})

describe('specification link additional cases', () => {
  it('skips components without a numeral or missing from the document', () => {
    const base = buildPdir()
    const pdir: PdirSemantic = {
      ...base,
      document: {
        ...base.document,
        components: [
          ...base.document.components,
          { id: 'c3' as ComponentId, name: '无标号', kind: 'structure', evidence: [] },
          { id: 'c4' as ComponentId, name: '非法标号', numeral: 'A', kind: 'structure', evidence: [] },
          { id: 'c5' as ComponentId, name: '别图部件', numeral: '5', kind: 'structure', evidence: [] },
        ],
      },
      figures: [{
        ...base.figures[0]!,
        components: [...base.figures[0]!.components, 'c3' as ComponentId, 'c4' as ComponentId, 'missing' as ComponentId],
      }],
    }
    const findings = findSpecLinkFindings({
      specification: '# 说明书\n\n## 具体实施方式\n\n图1中，壳体12、底座2与法兰5相连。\n',
      pdir,
      figureId: FIGURE,
    })
    expect(findings).toEqual([])
  })
})

describe('annotation branch coverage edges', () => {
  function twoFigurePdir(): PdirSemantic {
    const base = buildPdir()
    return {
      ...base,
      figures: [
        base.figures[0]!,
        { ...base.figures[0]!, id: 'fig-2' as FigureId, number: 2 },
      ],
    }
  }

  it('leaves other figures untouched when applying a patch', () => {
    const artifact = buildArtifact(styleFor(), twoFigurePdir())
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{ op: 'relabel', componentId: COMPONENT, name: '上壳体' }],
      unresolved: [],
    }
    const applied = applyAnnotationPatch(artifact.pdir, FIGURE, patch)
    expect(applied.figures[1]).toBe(artifact.pdir.figures[1])
  })

  it('resolves a view-target annotation and rejects relation targets in assert', () => {
    const base = buildPdir()
    const viewPdir: PdirSemantic = {
      ...base,
      figures: [{
        ...base.figures[0]!,
        annotations: [{
          id: ANNOTATION,
          groupId: GROUP,
          kind: 'numeral',
          target: { kind: 'view', viewId: VIEW },
          text: '12',
          evidence: [],
        }],
      }],
    }
    const viewArtifact = buildArtifact(styleFor(), viewPdir)
    const patch = bridgeAnnotationHints({
      artifact: viewArtifact,
      geometry: buildGeometry(),
      hints: [{ markId: 'v', svgSha256: hex('a'), annotationId: ANNOTATION, px: { x: 300, y: 50 } }],
      space: { viewBox: { x: 0, y: 0, width: 100, height: 60 }, widthMm: 100, heightMm: 60, surfacePx: { width: 500, height: 300 } },
    })
    expect(patch.ops[0]).toMatchObject({ to: { viewId: VIEW, positionHintMm: { xMm: 60, yMm: 10 } } })
    const relationPdir: PdirSemantic = {
      ...base,
      figures: [{
        ...base.figures[0]!,
        annotations: [{
          ...base.figures[0]!.annotations[0]!,
          target: { kind: 'relation', viewId: VIEW, relationId: 'r1' as RelationId },
        }],
      }],
    }
    const relationArtifact = buildArtifact(styleFor(), relationPdir)
    const relationPatch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(relationArtifact),
      artifactDigest: relationArtifact.digests.artifactDigest,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, positionHintMm: { xMm: 1, yMm: 1 } },
      }],
      unresolved: [],
    }
    expectPatchRejected(relationPatch, relationArtifact, buildGeometry(), /没有可移动的部件目标/)
  })

  it('skips annotations without text when resolving by pixel', () => {
    const base = buildPdir()
    const pdir: PdirSemantic = {
      ...base,
      figures: [{
        ...base.figures[0]!,
        annotations: [
          {
            id: 'ann:no-text' as AnnotationId,
            groupId: 'ann-group:no-text' as AnnotationGroupId,
            kind: 'numeral',
            target: { kind: 'component', viewId: VIEW, componentId: COMPONENT },
            evidence: [],
          },
          ...base.figures[0]!.annotations,
        ],
      }],
    }
    const artifact = buildArtifact(styleFor(), pdir)
    const patch = bridgeAnnotationHints({
      artifact,
      geometry: buildGeometry(),
      hints: [{ markId: 'x', svgSha256: hex('a'), px: { x: 150, y: 25 } }],
      space: { viewBox: { x: 0, y: 0, width: 100, height: 60 }, widthMm: 100, heightMm: 60, surfacePx: { width: 500, height: 300 } },
    })
    expect(patch.ops[0]).toMatchObject({ annotationId: ANNOTATION })
  })

  it('accepts valid remove and view-name ops', () => {
    const artifact = buildArtifact(styleFor())
    const geometry = buildGeometry()
    const remove: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{ op: 'remove-numeral', groupId: GROUP }],
      unresolved: [],
    }
    assertAnnotationPatch(remove, artifact, geometry)
    const viewName: AnnotationPatch = {
      ...remove,
      ops: [{ op: 'set-view-name', viewId: VIEW, name: '右视图' }],
    }
    assertAnnotationPatch(viewName, artifact, geometry)
  })

  it('rejects a patch moving a figure target', () => {
    const base = buildPdir()
    const pdir: PdirSemantic = {
      ...base,
      figures: [{
        ...base.figures[0]!,
        annotations: [{
          ...base.figures[0]!.annotations[0]!,
          target: { kind: 'figure', figureId: FIGURE },
        }],
      }],
    }
    const artifact = buildArtifact(styleFor(), pdir)
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, positionHintMm: { xMm: 1, yMm: 1 } },
      }],
      unresolved: [],
    }
    expectPatchRejected(patch, artifact, buildGeometry(), /没有可移动的部件目标/)
  })

  it('rejects a missing anchor and a non-finite y hint', () => {
    const artifact = buildArtifact(styleFor())
    const missingAnchor: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{ op: 'move-annotation', annotationId: ANNOTATION, to: { viewId: VIEW, anchorId: 'missing' } }],
      unresolved: [],
    }
    expectPatchRejected(missingAnchor, artifact, buildGeometry(), /不在图的 PDIR-G/)
    const badY: AnnotationPatch = {
      ...missingAnchor,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, positionHintMm: { xMm: 1, yMm: Number.NaN } },
      }],
    }
    expectPatchRejected(badY, artifact, buildGeometry(), /有限毫米坐标/)
  })

  it('keeps unmatched annotations during a move and updates the second view', () => {
    const base = buildPdir()
    const pdir: PdirSemantic = {
      ...base,
      figures: [{
        ...base.figures[0]!,
        views: [...base.figures[0]!.views, {
          id: 'view:second' as ViewId,
          kind: 'detail',
          name: '局部',
          evidence: [],
          projection: 'first-angle',
        }],
        annotations: [
          ...base.figures[0]!.annotations,
          {
            id: 'ann:other' as AnnotationId,
            groupId: 'ann-group:other' as AnnotationGroupId,
            kind: 'numeral',
            target: { kind: 'component', viewId: VIEW, componentId: COMPONENT },
            text: '99',
            evidence: [],
          },
        ],
      }],
    }
    const artifact = buildArtifact(styleFor(), pdir)
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [
        { op: 'move-annotation', annotationId: ANNOTATION, to: { viewId: VIEW, anchorId: 'anchor:2' } },
        { op: 'set-view-name', viewId: 'view:second' as ViewId, name: '局部放大' },
      ],
      unresolved: [],
    }
    const applied = applyAnnotationPatch(artifact.pdir, FIGURE, patch)
    expect(applied.figures[0]?.annotations.find(annotation => annotation.id === 'ann:other')).toBeDefined()
    expect(applied.figures[0]?.views[1]?.name).toBe('局部放大')

    // 一次补丁改两个视图：两条视图名标注必须各有自己的 id，不能共用同一条。
    const both = applyAnnotationPatch(artifact.pdir, FIGURE, {
      ...patch,
      ops: [
        { op: 'set-view-name', viewId: 'view:second' as ViewId, name: '局部放大' },
        { op: 'set-view-name', viewId: VIEW, name: '主视图' },
      ],
    })
    const viewNameIds = both.figures[0]?.annotations.filter(annotation => annotation.kind === 'view-name').map(annotation => annotation.id) ?? []
    expect(viewNameIds).toHaveLength(2)
    expect(new Set(viewNameIds).size).toBe(2)
  })

  it('skips text sync for annotations without text or non-text elements', () => {
    const artifact = buildArtifact(styleFor())
    const base = buildGeometry()
    const { text: _text, ...withoutText } = artifact.pdir.figures[0]!.annotations[0]!
    const pdirWithPlain: PdirSemantic = {
      ...artifact.pdir,
      figures: [{
        ...artifact.pdir.figures[0]!,
        annotations: [withoutText],
      }],
    }
    const geometry = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: pdirWithPlain,
      figureId: FIGURE,
      base,
      patch: {
        version: 1,
        artifactRef: drawingArtifactRef(artifact),
        artifactDigest: artifact.digests.artifactDigest,
        ops: [],
        unresolved: [],
      },
    })
    expect(geometry.elements).toEqual(base.elements)
  })

  it('uses a polyline leader and falls back when the leader has no start', () => {
    const artifact = buildArtifact(styleFor())
    const polylineBase = buildGeometry({
      elements: [
        buildGeometry().elements[0]!,
        {
          id: 'annotation:0:numeral:1',
          owner: { kind: 'annotation', id: ANNOTATION },
          viewId: VIEW,
          role: 'numeral',
          shape: { kind: 'text', origin: { xMm: 30, yMm: 5 }, text: '12' },
          appearance: { stylePointer: '/fonts/bodyMm' },
        },
        {
          id: 'annotation:0:leader:1',
          owner: { kind: 'annotation', id: ANNOTATION },
          viewId: VIEW,
          role: 'leader',
          shape: { kind: 'polyline', points: [{ xMm: 10, yMm: 10 }, { xMm: 12, yMm: 12 }], closed: false },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
      ],
    })
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{ op: 'move-annotation', annotationId: ANNOTATION, to: { viewId: VIEW, anchorId: 'anchor:2' } }],
      unresolved: [],
    }
    const moved = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base: polylineBase,
      patch,
    })
    expect(moved.elements.find(element => element.role === 'leader')?.shape)
      .toMatchObject({ points: [{ xMm: 20, yMm: 10 }, { xMm: 22, yMm: 12 }] })

    const circleLeader = buildGeometry({
      elements: [
        buildGeometry().elements[0]!,
        buildGeometry().elements[1]!,
        {
          id: 'annotation:0:leader:1',
          owner: { kind: 'annotation', id: ANNOTATION },
          viewId: VIEW,
          role: 'leader',
          shape: { kind: 'circle', center: { xMm: 10, yMm: 10 }, radiusMm: 1 },
          appearance: { stylePointer: '/lineWidthsMm/thin' },
        },
      ],
    })
    const fallback = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base: circleLeader,
      patch,
    })
    expect(fallback.elements.find(element => element.role === 'numeral')?.shape)
      .toMatchObject({ origin: { xMm: 20, yMm: 10 } })
  })
})

describe('remaining annotation branches', () => {
  it('keeps the nearest annotation when several texts compete', () => {
    const base = buildPdir()
    const pdir: PdirSemantic = {
      ...base,
      figures: [{
        ...base.figures[0]!,
        annotations: [
          base.figures[0]!.annotations[0]!,
          {
            id: 'ann:far' as AnnotationId,
            groupId: 'ann-group:far' as AnnotationGroupId,
            kind: 'numeral',
            target: { kind: 'component', viewId: VIEW, componentId: COMPONENT },
            text: '13',
            evidence: [],
          },
        ],
      }],
    }
    const artifact = buildArtifact(styleFor(), pdir)
    const geometry = buildGeometry({
      elements: [
        ...buildGeometry().elements,
        {
          id: 'annotation:1:numeral:1',
          owner: { kind: 'annotation', id: 'ann:far' as AnnotationId },
          viewId: VIEW,
          role: 'numeral',
          shape: { kind: 'text', origin: { xMm: 80, yMm: 50 }, text: '13' },
          appearance: { stylePointer: '/fonts/bodyMm' },
        },
      ],
    })
    const patch = bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{ markId: 'x', svgSha256: hex('a'), px: { x: 150, y: 25 } }],
      space: { viewBox: { x: 0, y: 0, width: 100, height: 60 }, widthMm: 100, heightMm: 60, surfacePx: { width: 500, height: 300 } },
    })
    expect(patch.ops[0]).toMatchObject({ annotationId: ANNOTATION })
  })

  it('reports a missing target for an unknown annotation id or group', () => {
    const artifact = buildArtifact(styleFor())
    const patch = bridgeAnnotationHints({
      artifact,
      geometry: buildGeometry(),
      hints: [
        { markId: 'a', svgSha256: hex('a'), annotationId: 'ann:none', px: { x: 300, y: 50 } },
        { markId: 'b', svgSha256: hex('a'), groupId: 'group:none', px: { x: 300, y: 50 } },
      ],
      space: { viewBox: { x: 0, y: 0, width: 100, height: 60 }, widthMm: 100, heightMm: 60, surfacePx: { width: 500, height: 300 } },
    })
    expect(patch.unresolved).toEqual([
      { markId: 'a', reason: 'group-missing' },
      { markId: 'b', reason: 'group-missing' },
    ])
  })

  it('leaves a positional hint unresolved when two annotations share the hit radius', () => {
    const base = buildPdir()
    const pdir: PdirSemantic = {
      ...base,
      figures: [{
        ...base.figures[0]!,
        annotations: [
          base.figures[0]!.annotations[0]!,
          {
            id: 'ann:near' as AnnotationId,
            groupId: 'ann-group:near' as AnnotationGroupId,
            kind: 'numeral',
            target: { kind: 'component', viewId: VIEW, componentId: COMPONENT },
            text: '13',
            evidence: [],
          },
        ],
      }],
    }
    const artifact = buildArtifact(styleFor(), pdir)
    const geometry = buildGeometry({
      elements: [
        ...buildGeometry().elements,
        {
          id: 'annotation:1:numeral:1',
          owner: { kind: 'annotation', id: 'ann:near' as AnnotationId },
          viewId: VIEW,
          role: 'numeral',
          shape: { kind: 'text', origin: { xMm: 34, yMm: 5 }, text: '13' },
          appearance: { stylePointer: '/fonts/bodyMm' },
        },
      ],
    })
    const patch = bridgeAnnotationHints({
      artifact,
      geometry,
      hints: [{ markId: 'x', svgSha256: hex('a'), px: { x: 160, y: 25 } }],
      space: { viewBox: { x: 0, y: 0, width: 100, height: 60 }, widthMm: 100, heightMm: 60, surfacePx: { width: 500, height: 300 } },
    })
    expect(patch.ops).toEqual([])
    expect(patch.unresolved[0]).toMatchObject({ markId: 'x', reason: 'target-ambiguous' })
  })

  it('rejects an infinite y hint', () => {
    const artifact = buildArtifact(styleFor())
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, positionHintMm: { xMm: 1, yMm: Number.POSITIVE_INFINITY } },
      }],
      unresolved: [],
    }
    expectPatchRejected(patch, artifact, buildGeometry(), /有限毫米坐标/)
  })

  it('keeps other groups when removing one group', () => {
    const artifact = buildArtifact(styleFor())
    const pdir: PdirSemantic = {
      ...artifact.pdir,
      figures: [{
        ...artifact.pdir.figures[0]!,
        annotations: [
          ...artifact.pdir.figures[0]!.annotations,
          {
            id: 'ann:other' as AnnotationId,
            groupId: 'ann-group:other' as AnnotationGroupId,
            kind: 'numeral',
            target: { kind: 'component', viewId: VIEW, componentId: COMPONENT },
            text: '99',
            evidence: [],
          },
        ],
      }],
    }
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{ op: 'remove-numeral', groupId: GROUP }],
      unresolved: [],
    }
    const geometry = solveAnnotationPatch({
      sourcePdir: pdir,
      pdir,
      figureId: FIGURE,
      base: buildGeometry(),
      patch,
    })
    expect(geometry.elements.map(element => element.role)).toEqual(['outline'])
  })

  it('moves a view-target annotation by position hint', () => {
    const base = buildPdir()
    const pdir: PdirSemantic = {
      ...base,
      figures: [{
        ...base.figures[0]!,
        annotations: [{
          ...base.figures[0]!.annotations[0]!,
          target: { kind: 'view', viewId: VIEW },
        }],
      }],
    }
    const artifact = buildArtifact(styleFor(), pdir)
    const patch: AnnotationPatch = {
      version: 1,
      artifactRef: drawingArtifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      ops: [{
        op: 'move-annotation',
        annotationId: ANNOTATION,
        to: { viewId: VIEW, positionHintMm: { xMm: 50, yMm: 30 } },
      }],
      unresolved: [],
    }
    const geometry = solveAnnotationPatch({
      sourcePdir: artifact.pdir,
      pdir: applyAnnotationPatch(artifact.pdir, FIGURE, patch),
      figureId: FIGURE,
      base: buildGeometry({
        elements: buildGeometry().elements.filter(element => element.role !== 'leader'),
      }),
      patch,
    })
    expect(geometry.elements.find(element => element.role === 'numeral')?.shape)
      .toMatchObject({ origin: { xMm: 50, yMm: 30 } })
  })
})
