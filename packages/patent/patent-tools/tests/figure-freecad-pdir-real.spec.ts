import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  sha256Hex,
  type ApprovalReceiptVerifier,
  type CaseId,
  type DrawingArtifact,
  type PdirGeometry,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  createApprovalReceiptVerifier,
  getArtifact,
  putApprovalReceipt,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  buildPdirFigureArtifact,
  preparePdirFigure,
  resolveDrawingStyle,
  specificationSourceRef,
} from '../src/figure/engine.ts'
import { findFreeCadCmd, renderStructureViews } from '../src/figure/freecad-renderer.ts'
import type { StructureAnchorCandidate } from '../src/figure/freecad-structure-script.ts'
import { resolveProjectionModelSources } from '../src/figure/pdir/projection-sources.ts'
import type { StructureEdgePolicy } from '../src/figure/structure-edge-policy.ts'
import { realSubprocess } from './freecad-real-subprocess.ts'

/**
 * D1/D2 真实 FreeCAD 正式 PDIR 求解：只有本机装有 freecadcmd 时运行；无 FreeCAD
 * 环境整组跳过（`DSH_CAD_CI_SIGNAL=1` 的 CI 环境要求零跳过，见 figure-cad-ci-signal）。
 */

const hasFreeCad = findFreeCadCmd() !== undefined
const runtime = realSubprocess()
const APPROVAL_ISSUER = 'host'
const APPROVAL_KEY = 'fixture-approval-key'
const FIXTURE = join(import.meta.dirname, 'fixtures', 'structure-bracket.step')
const PIN_FIXTURE = join(import.meta.dirname, 'fixtures', 'structure-pin.step')
const BLOCKER_FIXTURE = join(import.meta.dirname, 'fixtures', 'structure-blocker.step')
const FILLET_FIXTURE = join(import.meta.dirname, 'fixtures', 'structure-fillet.step')
const SPLINE_FIXTURE = join(import.meta.dirname, 'fixtures', 'structure-spline.step')
const TIMEOUT = 180_000

const tempDirs: string[] = []

function tempDir(prefix = 'dsh-freecad-pdir-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** 真实 FreeCAD 投影端口。 */
function renderPort() {
  return (spec: Parameters<typeof renderStructureViews>[1]) =>
    renderStructureViews(runtime, spec, { renderTimeoutMs: 120_000 })
}

/** 带摘要校验的审批替身：只接受绑定当前 semanticDigest 的 receipt。 */
function verifierFor(expectedDigest: string): ApprovalReceiptVerifier {
  return {
    verify: async (request) => {
      if (request.expected?.scope === 'figure-semantic' && request.expected.semanticDigest !== expectedDigest) {
        throw new Error(`semantic digest mismatch: ${request.expected.semanticDigest} != ${expectedDigest}`)
      }
      return { receiptRef: request.receiptRef, issuer: APPROVAL_ISSUER, decision: 'approved' }
    },
  }
}

/** 准备并构建一件投影图。 */
async function buildProjection(args: {
  readonly dir: string
  readonly figureNumber: number
  readonly figureInput: Readonly<Record<string, JsonValue>>
  readonly typeId: string
  readonly specification: string
  readonly signal?: AbortSignal
  readonly anchorCandidatesByCallout?: readonly (readonly StructureAnchorCandidate[])[]
  readonly structureEdgePolicy?: StructureEdgePolicy
}): Promise<{
  readonly built: Awaited<ReturnType<typeof buildPdirFigureArtifact>>
  readonly artifact: DrawingArtifact
  readonly geometry: PdirGeometry
  readonly caseDir: string
}> {
  const caseId = 'case-freecad-1' as CaseId
  const caseDir = join(args.dir, 'case')
  const outputDir = join(args.dir, 'out')
  const sources = await resolveProjectionModelSources(args.figureInput, args.dir, 'test')
  const specification = { text: args.specification, sourceRef: specificationSourceRef(args.specification) }
  const prepared = preparePdirFigure({
    caseId,
    figureNumber: args.figureNumber,
    figureInput: args.figureInput,
    typeId: args.typeId,
    specification,
    modelSources: sources.sources,
  })
  const receipt = {
    version: 1 as const,
    caseId,
    scope: 'figure-semantic' as const,
    decision: 'approved' as const,
    reviewer: 'fixture',
    reviewedAt: '2026-12-19T00:00:00.000Z',
    issuer: APPROVAL_ISSUER,
    semanticDigest: prepared.semanticDigest,
  }
  const envelope = await putApprovalReceipt(caseDir, receipt, APPROVAL_KEY)
  const built = await buildPdirFigureArtifact({
    caseId,
    figureNumber: args.figureNumber,
    figureInput: args.figureInput,
    typeId: args.typeId,
    caseDir,
    outputDir,
    filename: `fig${String(args.figureNumber)}`,
    style: resolveDrawingStyle({ office: 'cnipa', typeId: args.typeId }),
    fontName: 'Helvetica',
    dotEngine: 'dot',
    fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
    receiptRef: envelope.receiptRef,
    approvals: createApprovalReceiptVerifier({
      trustedIssuers: [APPROVAL_ISSUER],
      signatureKey: APPROVAL_KEY,
    }),
    renderStructure: renderPort(),
    cwd: args.dir,
    ...(args.anchorCandidatesByCallout === undefined
      ? {}
      : { anchorCandidatesByCallout: args.anchorCandidatesByCallout }),
    ...(args.structureEdgePolicy === undefined ? {} : { structureEdgePolicy: args.structureEdgePolicy }),
    ...(args.signal === undefined ? {} : { signal: args.signal }),
    specification,
  })
  const stored = await getArtifact(caseDir, built.artifactRef)
  const artifact = JSON.parse(stored.text) as DrawingArtifact
  const geometry = JSON.parse(readFileSync(built.geometryPath, 'utf8')) as PdirGeometry
  return { built, artifact, geometry, caseDir }
}

/** 提取 path 的所有坐标点。 */
function pathPoints(elements: readonly { shape: { kind: string; d?: string } }[]): [number, number][] {
  const points: [number, number][] = []
  for (const element of elements) {
    if (element.shape.kind !== 'path' || element.shape.d === undefined) continue
    const numbers = [...element.shape.d.matchAll(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)].map(match => Number(match[0]))
    for (let index = 0; index + 1 < numbers.length; index += 2) {
      points.push([numbers[index] as number, numbers[index + 1] as number])
    }
  }
  return points
}

describe.skipIf(!hasFreeCad)('real FreeCAD formal PDIR structure solve (D1)', () => {
  it('projects a single STEP part into PDIR-G with unit, direction, edge ownership, hidden lines, anchors and model digest', async () => {
    const dir = tempDir()
    const model = join(dir, 'bracket.step')
    writeFileSync(model, readFileSync(FIXTURE))
    const figureInput: Record<string, JsonValue> = {
      figure_type: 'mechanical.structure',
      figure_number: 1,
      model_path: model,
      views: ['front', 'top'],
      show_hidden: true,
      hidden_line_style: 'dashed',
      callouts: [
        { numeral: '100', label: '立柱', point3d: [0, 0, 24], model: 0 },
        { numeral: '102', label: '底板', point3d: [0, -12, 0], model: 0 },
      ],
    }
    const specification = [
      '## 具体实施方式',
      '',
      '立柱100立于底板102上方。',
    ].join('\n')
    const { built, artifact, geometry } = await buildProjection({
      dir,
      figureNumber: 1,
      figureInput,
      typeId: 'mechanical.structure',
      specification,
    })
    expect(built.artifact.engine.renderer).toBe('freecad-techdraw')
    expect(artifact.engine.renderer).toBe('freecad-techdraw')
    expect(geometry.version).toBe(2)
    expect(geometry.widthMm).toBeGreaterThan(40)
    expect(geometry.heightMm).toBeGreaterThan(20)

    // PDIR-S 登记的视图与默认视图一致；模型来源摘要进入文档与单图来源摘要。
    expect(artifact.pdir.figures[0]?.views.map(view => view.name)).toEqual(['front', 'top'])
    const modelSource = artifact.pdir.document.sources.find(source => source.ref === model)
    expect(modelSource).toBeDefined()
    expect(modelSource?.sha256).toMatch(/^[0-9a-f]{64}$/u)
    expect(modelSource?.mediaType).toBe('model/step')

    // 每个 view 的几何都有归属：单零件路径归属到部件，件号文本归属到部件。
    const firstFigure = artifact.pdir.figures[0]!
    const frontView = firstFigure.views.find(view => view.name === 'front')!
    const frontElements = geometry.elements.filter(element => element.viewId === frontView.id)
    expect(frontElements.length).toBeGreaterThan(3)
    expect(frontElements.some(element => element.owner.kind === 'component')).toBe(true)
    expect(frontElements.some(element => element.role === 'outline')).toBe(true)
    expect(frontElements.some(element => element.role === 'numeral')).toBe(true)
    // 隐藏线以 edge 角色与虚线线型输出，不再借用 FreeCAD 原始细实线。
    const hidden = frontElements.filter(element => element.role === 'edge')
    expect(hidden.length).toBeGreaterThan(0)
    expect(hidden.every(element => element.lineStyle === 'dashed')).toBe(true)
    expect(hidden.every(element => element.appearance.stylePointer === '/lineWidthsMm/thin')).toBe(true)

    // 单位与投影方向：front 视图中模型总宽约 40 毫米；立柱顶锚点在底板底锚点上方。
    const frontPoints = pathPoints(geometry.elements.filter(element => element.viewId === frontView.id))
    const xs = frontPoints.map(([x]) => x)
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(40)
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(100)
    const frontAnchors = geometry.anchors.filter(anchor => anchor.viewId === frontView.id)
    expect(frontAnchors).toHaveLength(2)
    const topAnchor = frontAnchors.find(anchor => String(anchor.componentId) === String(artifact.pdir.figures[0]?.components[0]))!
    const bottomAnchor = frontAnchors.find(anchor => String(anchor.componentId) === String(artifact.pdir.figures[0]?.components[1]))!
    expect(topAnchor.point.yMm).toBeLessThan(bottomAnchor.point.yMm)
    expect(frontAnchors.every(anchor => anchor.visibility === 'visible')).toBe(true)
    expect(frontAnchors.every(anchor => anchor.source === 'explicit')).toBe(true)

    // top 视图独立生成锚点，同一 3D 点在不同视图有不同的 2D 投影与视图 id。
    const topView = firstFigure.views.find(view => view.name === 'top')!
    const topAnchors = geometry.anchors.filter(anchor => anchor.viewId === topView.id)
    expect(topAnchors).toHaveLength(2)
    expect(topAnchors.map(anchor => anchor.id)).not.toEqual(frontAnchors.map(anchor => anchor.id))

    // 交付 SVG 来自 PDIR-G；复核记录存在且包含全部图元。
    expect(built.svgText).toContain('<svg')
    expect(built.svgText).toContain('data-dsh-entity')
    expect(built.renderCheck.findings).toEqual(expect.any(Array))
  }, TIMEOUT)

  it('computes occlusion per view and fails model digest changes against an old approval', async () => {
    const dir = tempDir()
    const bracket = join(dir, 'bracket.step')
    const blocker = join(dir, 'blocker.step')
    writeFileSync(bracket, readFileSync(FIXTURE))
    writeFileSync(blocker, readFileSync(BLOCKER_FIXTURE))
    const figureInput: Record<string, JsonValue> = {
      figure_type: 'mechanical.assembly',
      figure_number: 1,
      model_paths: [bracket, blocker],
      views: ['front'],
      callouts: [
        { numeral: '1', label: '底板', point3d: [0, -12, 2], model: 0 },
        { numeral: '2', label: '挡块', point3d: [0, -20, 5], model: 1 },
      ],
    }
    const specification = ['## 具体实施方式', '', '底板1位于挡块2后方。'].join('\n')
    const { artifact, geometry } = await buildProjection({
      dir,
      figureNumber: 1,
      figureInput,
      typeId: 'mechanical.assembly',
      specification,
    })
    const viewId = artifact.pdir.figures[0]?.views[0]?.id
    const anchors = geometry.anchors.filter(anchor => anchor.viewId === viewId)
    expect(anchors).toHaveLength(2)
    const blocked = anchors.find(anchor => String(anchor.componentId) === String(artifact.pdir.figures[0]?.components[0]))!
    const visible = anchors.find(anchor => String(anchor.componentId) === String(artifact.pdir.figures[0]?.components[1]))!
    // 底板前表面锚点被前方挡块遮挡；挡块自身前表面锚点可见。
    expect(blocked.visibility).toBe('occluded')
    expect(visible.visibility).toBe('visible')

    // 装配边归属：两个零件的路径分别归属到各自部件。
    const owners = new Set(
      geometry.elements
        .filter(element => element.role === 'outline' || element.role === 'edge')
        .map(element => `${element.owner.kind}:${String(element.owner.id)}`),
    )
    expect(owners.size).toBeGreaterThanOrEqual(2)

    // 模型替换：同一路径内容变化后 prepare 语义摘要改变，旧 receipt 不能批准新模型。
    const caseId = 'case-freecad-1' as CaseId
    const specificationRef = { text: specification, sourceRef: specificationSourceRef(specification) }
    const sourcesA = await resolveProjectionModelSources(figureInput, dir, 'test')
    const digestA = preparePdirFigure({
      caseId,
      figureNumber: 1,
      figureInput,
      typeId: 'mechanical.assembly',
      specification: specificationRef,
      modelSources: sourcesA.sources,
    }).semanticDigest
    writeFileSync(blocker, readFileSync(PIN_FIXTURE))
    const sourcesB = await resolveProjectionModelSources(figureInput, dir, 'test')
    const digestB = preparePdirFigure({
      caseId,
      figureNumber: 1,
      figureInput,
      typeId: 'mechanical.assembly',
      specification: specificationRef,
      modelSources: sourcesB.sources,
    }).semanticDigest
    expect(digestB).not.toBe(digestA)

    const oldReceiptRef = `figure_review@${'a'.repeat(64)}`
    await expect(buildPdirFigureArtifact({
      caseId,
      figureNumber: 1,
      figureInput,
      typeId: 'mechanical.assembly',
      caseDir: join(dir, 'case-stale'),
      outputDir: join(dir, 'out-stale'),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.assembly' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: oldReceiptRef,
      approvals: verifierFor(digestA),
      renderStructure: renderPort(),
      cwd: dir,
      specification: specificationRef,
    })).rejects.toThrow(/digest|摘要|拒绝/u)
  }, TIMEOUT)

  it('uses per-view candidates for source-bound builds: front occlusion omits elements while rear coverage satisfies the required part', async () => {
    const dir = tempDir()
    const bracket = join(dir, 'bracket.step')
    const blocker = join(dir, 'blocker.step')
    writeFileSync(bracket, readFileSync(FIXTURE))
    writeFileSync(blocker, readFileSync(BLOCKER_FIXTURE))
    const figureInput: Record<string, JsonValue> = {
      figure_type: 'mechanical.assembly',
      figure_number: 1,
      model_paths: [bracket, blocker],
      views: ['front', 'rear'],
      callouts: [
        { numeral: '1', label: '底板', point3d: [0, 12, 2], model: 0 },
        { numeral: '2', label: '挡块', point3d: [0, -20, 5], model: 1 },
      ],
    }
    const specification = ['## 具体实施方式', '', '底板1与挡块2相邻。'].join('\n')
    const candidates: readonly (readonly StructureAnchorCandidate[])[] = [
      [{ ruleId: 'base-surface', priority: 0, point3d: [0, 12, 2] }],
      [{ ruleId: 'blocker-surface', priority: 0, point3d: [0, -20, 5] }],
    ]
    const { artifact, geometry } = await buildProjection({
      dir,
      figureNumber: 1,
      figureInput,
      typeId: 'mechanical.assembly',
      specification,
      anchorCandidatesByCallout: candidates,
    })
    const figure = artifact.pdir.figures[0]!
    const frontId = figure.views.find(view => view.name === 'front')!.id
    const rearId = figure.views.find(view => view.name === 'rear')!.id
    const base = figure.components[0]!
    const blockerComponent = figure.components[1]!
    expect(geometry.anchors.find(anchor => anchor.viewId === frontId && anchor.componentId === base)?.visibility).toBe('occluded')
    expect(geometry.anchors.find(anchor => anchor.viewId === rearId && anchor.componentId === base)?.visibility).toBe('visible')
    expect(geometry.elements.filter(element =>
      element.viewId === frontId
      && element.owner.kind === 'component'
      && element.owner.id === base
      && (element.role === 'leader' || element.role === 'numeral'))).toHaveLength(0)
    expect(geometry.elements.filter(element =>
      element.viewId === frontId
      && element.owner.kind === 'component'
      && element.owner.id === blockerComponent
      && (element.role === 'leader' || element.role === 'numeral')).length).toBeGreaterThan(0)

    await expect(buildProjection({
      dir: join(dir, 'front-only'),
      figureNumber: 1,
      figureInput: { ...figureInput, views: ['front'] },
      typeId: 'mechanical.assembly',
      specification,
      anchorCandidatesByCallout: candidates,
    })).rejects.toThrow(/必需部件/u)
  }, TIMEOUT)

  it('records per-view visibility, exploded part ownership, details, centerlines and hidden lines', async () => {
    const dir = tempDir()
    const bracket = join(dir, 'bracket.step')
    const blocker = join(dir, 'blocker.step')
    writeFileSync(bracket, readFileSync(FIXTURE))
    writeFileSync(blocker, readFileSync(BLOCKER_FIXTURE))

    // 同一锚点在 front 被挡块遮住、在 top 可见：逐视图结论互不继承。
    const assembled = await buildProjection({
      dir: join(dir, 'view-visibility'),
      figureNumber: 1,
      figureInput: {
        figure_type: 'mechanical.assembly',
        figure_number: 1,
        model_paths: [bracket, blocker],
        views: ['front', 'top'],
        callouts: [
          { numeral: '1', label: '底板', point3d: [0, -12, 2], model: 0 },
          { numeral: '2', label: '挡块', point3d: [0, -20, 5], model: 1 },
        ],
      },
      typeId: 'mechanical.assembly',
      specification: ['## 具体实施方式', '', '底板1与挡块2相邻。'].join('\n'),
    })
    const viewIds = new Map(assembled.artifact.pdir.figures[0]?.views.map(view => [view.name, view.id]))
    const frontAnchors = assembled.geometry.anchors.filter(anchor => anchor.viewId === viewIds.get('front'))
    const topAnchors = assembled.geometry.anchors.filter(anchor => anchor.viewId === viewIds.get('top'))
    expect(frontAnchors).toHaveLength(2)
    expect(topAnchors).toHaveLength(2)
    const assembledFirst = assembled.artifact.pdir.figures[0]!
    const frontBlocked = frontAnchors.find(anchor => String(anchor.componentId) === String(assembledFirst.components[0]))!
    const topBlocked = topAnchors.find(anchor => String(anchor.componentId) === String(assembledFirst.components[0]))!
    expect(frontBlocked.visibility).toBe('occluded')
    expect(topBlocked.visibility).toBe('visible')

    // 分解图：两零件分开投影，路径归属分别落到各自部件；件号索引与模型顺序对齐。
    const exploded = await buildProjection({
      dir: join(dir, 'exploded'),
      figureNumber: 1,
      figureInput: {
        figure_type: 'mechanical.assembly',
        figure_number: 1,
        model_paths: [bracket, PIN_FIXTURE],
        views: ['front'],
        exploded: true,
        callouts: [
          { numeral: '1', label: '底板', point3d: [0, 0, 24], model: 0 },
          { numeral: '2', label: '圆柱销', point3d: [30, 0, 40], model: 1 },
        ],
      },
      typeId: 'mechanical.assembly',
      specification: ['## 具体实施方式', '', '底板1与圆柱销2分离展示。'].join('\n'),
      structureEdgePolicy: { dropEdgeKinds: ['seam'] },
    })
    const explodedComplex = exploded.artifact.pdir.figures[0]!.components
    const explodedOwners = new Set(
      exploded.geometry.elements
        .filter(element => element.role === 'outline' || element.role === 'edge')
        .map(element => String(element.owner.id)),
    )
    expect(explodedOwners.has(String(explodedComplex[0]))).toBe(true)
    expect(explodedOwners.has(String(explodedComplex[1]))).toBe(true)
    const explodedAnchors = exploded.geometry.anchors
    expect(explodedAnchors.map(anchor => String(anchor.componentId)).sort()).toEqual(
      [String(explodedComplex[0]), String(explodedComplex[1])].sort(),
    )
    expect(explodedAnchors.every(anchor => anchor.visibility === 'visible')).toBe(true)
    const explodedProjection = exploded.built.projectionSvgs?.[0]
    expect(explodedProjection).toBeDefined()
    if (explodedProjection === undefined) return
    expect(readFileSync(join(exploded.caseDir, explodedProjection.originalRef.ref), 'utf8'))
      .toContain('data-dsh-edge-kind=')
    expect(readFileSync(join(exploded.caseDir, explodedProjection.processedRef.ref), 'utf8'))
      .not.toContain('data-dsh-edge-kind="seam"')

    // 局部放大、中心线与虚线隐藏线：放大视图有独立 view id 与 view 归属，基视图画窗口标记。
    const detailed = await buildProjection({
      dir: join(dir, 'details'),
      figureNumber: 2,
      figureInput: {
        figure_type: 'mechanical.structure',
        figure_number: 2,
        model_path: bracket,
        views: ['front'],
        show_hidden: true,
        hidden_line_style: 'dashed',
        details: [{ base: 'front', center: [0, 0, 8], radius_mm: 8, scale: 2, reference: 'Ⅰ' }],
        centerlines: [{ view: 'front', from: [-20, 0], to: [20, 0] }],
        callouts: [{ numeral: '100', label: '立柱', point3d: [0, 0, 24], model: 0 }],
      },
      typeId: 'mechanical.structure',
      specification: ['## 具体实施方式', '', '立柱100与底板交界处放大。'].join('\n'),
    })
    const detailedViews = detailed.artifact.pdir.figures[0]?.views ?? []
    expect(detailedViews.map(view => view.kind)).toEqual(['primary', 'detail'])
    expect(detailedViews[1]?.scale).toBe(2)
    const detailViewId = detailedViews[1]!.id
    const detailElements = detailed.geometry.elements.filter(element => element.viewId === detailViewId)
    expect(detailElements.length).toBeGreaterThan(0)
    expect(detailElements.every(element => element.owner.kind === 'view')).toBe(true)
    expect(detailed.geometry.anchors).toHaveLength(1)
    expect(detailed.geometry.anchors[0]?.viewId).toBe(detailedViews[0]!.id)
    const baseElements = detailed.geometry.elements.filter(element => element.viewId === detailedViews[0]!.id)
    expect(baseElements.some(element => element.role === 'decoration' && element.shape.kind === 'circle')).toBe(true)
    expect(baseElements.some(element => element.shape.kind === 'text' && element.shape.text === 'Ⅰ')).toBe(true)
    const centerline = baseElements.find(element => element.role === 'centerline')
    expect(centerline).toMatchObject({ lineStyle: 'dash-dot', owner: { kind: 'view', id: detailedViews[0]!.id } })
    expect(baseElements.some(element => element.role === 'edge' && element.lineStyle === 'dashed')).toBe(true)
  }, TIMEOUT)

  it('keeps multi-instance component identity when two assembly entries share one model file', async () => {
    const dir = tempDir()
    const bracket = join(dir, 'bracket.step')
    writeFileSync(bracket, readFileSync(FIXTURE))
    const result = await buildProjection({
      dir,
      figureNumber: 1,
      figureInput: {
        figure_type: 'mechanical.assembly',
        figure_number: 1,
        model_paths: [bracket, bracket],
        views: ['front'],
        callouts: [
          { numeral: '1', label: '壳体', point3d: [0, 0, 24], model: 0 },
          { numeral: '2', label: '壳体', point3d: [0, -12, 0], model: 1 },
        ],
      },
      typeId: 'mechanical.assembly',
      specification: ['## 具体实施方式', '', '壳体1与壳体2同型。'].join('\n'),
    })
    const components = result.artifact.pdir.figures[0]!.components
    expect(components).toHaveLength(2)
    const anchorComponents = result.geometry.anchors.map(anchor => String(anchor.componentId)).sort()
    expect(anchorComponents).toEqual([String(components[0]), String(components[1])].sort())
    // 同模型路径的两个实例在图上重合，边归属无法唯一判定时退到视图级 owner，不指错零件。
    const geometryElements = result.geometry.elements.filter(element => element.shape.kind === 'path')
    expect(geometryElements.length).toBeGreaterThan(0)
    expect(geometryElements.every(element => element.owner.kind === 'view')).toBe(true)
  }, TIMEOUT)

  it('wires automatic centerlines into PDIR-G only when the payload enables them', async () => {
    const dir = tempDir()
    const model = join(dir, 'bracket.step')
    writeFileSync(model, readFileSync(FIXTURE))
    const figureInput = (autoCenterlines: boolean | undefined): Record<string, JsonValue> => ({
      figure_type: 'mechanical.structure',
      figure_number: 1,
      model_path: model,
      views: ['front', 'top'],
      callouts: [{ numeral: '100', label: '底板', point3d: [15, 12, 8], model: 0 }],
      ...(autoCenterlines === undefined ? {} : { auto_centerlines: autoCenterlines }),
    })
    const specification = ['## 具体实施方式', '', '底板100上树立圆柱。'].join('\n')
    const enabledDir = tempDir()
    const enabled = await buildProjection({
      dir: enabledDir,
      figureNumber: 1,
      figureInput: figureInput(true),
      typeId: 'mechanical.structure',
      specification,
    })
    expect((enabled.artifact.pdir.figures[0]?.payload as { structure: { autoCenterlines?: boolean } }).structure.autoCenterlines).toBe(true)
    const enabledCenterlines = enabled.geometry.elements.filter(element => element.role === 'centerline')
    expect(enabledCenterlines).toHaveLength(3)
    expect(enabledCenterlines.every(element => element.lineStyle === 'dash-dot')).toBe(true)

    const legacyDir = tempDir()
    const legacy = await buildProjection({
      dir: legacyDir,
      figureNumber: 1,
      figureInput: figureInput(undefined),
      typeId: 'mechanical.structure',
      specification,
    })
    const legacyPayload = legacy.artifact.pdir.figures[0]?.payload as { structure: { autoCenterlines?: boolean } }
    expect(legacyPayload.structure.autoCenterlines).toBeUndefined()
    expect(legacy.geometry.elements.filter(element => element.role === 'centerline')).toHaveLength(0)
  }, TIMEOUT)

  it('cleans its intermediate directory when FreeCAD is cancelled', async () => {
    const dir = tempDir()
    const model = join(dir, 'bracket.step')
    writeFileSync(model, readFileSync(FIXTURE))
    const figureInput: Record<string, JsonValue> = {
      figure_type: 'mechanical.structure',
      figure_number: 1,
      model_path: model,
      views: ['front'],
      callouts: [{ numeral: '100', label: '立柱', point3d: [0, 0, 24], model: 0 }],
    }
    const specification = ['## 具体实施方式', '', '立柱100立于底板上。'].join('\n')
    const controller = new AbortController()
    controller.abort()
    await expect(buildProjection({
      dir,
      figureNumber: 1,
      figureInput,
      typeId: 'mechanical.structure',
      specification,
      signal: controller.signal,
    })).rejects.toMatchObject({ code: 'tool_aborted' })
    const outDir = join(dir, 'out')
    if (existsSync(outDir)) {
      expect(readdirSync(outDir).filter(name => name.startsWith('.freecad-solve-'))).toEqual([])
    }
  }, TIMEOUT)
  it('classifies fillet curves while retaining technical outline and curve boundaries', async () => {
    const result = await buildProjection({
      dir: tempDir(),
      figureNumber: 1,
      typeId: 'mechanical.structure',
      specification: ['## 具体实施方式', '', '圆角轮廓的零件1。'].join('\n'),
      figureInput: {
        figure_type: 'mechanical.structure',
        figure_number: 1,
        model_path: FILLET_FIXTURE,
        views: ['front'],
        callouts: [{ numeral: '1', label: '圆角板', point3d: [0, 0, 10], model: 0 }],
      },
      structureEdgePolicy: { dropEdgeKinds: ['seam'] },
    })
    const report = result.built.projectionSvgs?.[0]
    expect(report).toBeDefined()
    if (report === undefined) return
    const original = readFileSync(join(result.caseDir, report.originalRef.ref), 'utf8')
    const processed = readFileSync(join(result.caseDir, report.processedRef.ref), 'utf8')
    expect(original).toContain('data-dsh-edge-kind="outline"')
    expect(original).toContain('data-dsh-edge-kind="curve"')
    expect(original).not.toContain('data-dsh-edge-kind="seam"')
    expect(processed).toContain('data-dsh-edge-kind="outline"')
    expect(processed).toContain('data-dsh-edge-kind="curve"')
    expect(processed).not.toContain('data-dsh-edge-kind="seam"')
    expect(processed.match(/data-dsh-edge-kind="outline"/g)).toHaveLength(
      original.match(/data-dsh-edge-kind="outline"/g)?.length ?? 0,
    )
    expect(processed.match(/data-dsh-edge-kind="curve"/g)).toHaveLength(
      original.match(/data-dsh-edge-kind="curve"/g)?.length ?? 0,
    )
    expect(report.removed.every(item => item.kind === 'seam')).toBe(true)
  }, TIMEOUT)
  it('persists original and processed projection SVG while dropping only explicit seam edges', async () => {
    const dir = tempDir()
    const result = await buildProjection({
      dir,
      figureNumber: 1,
      typeId: 'mechanical.structure',
      specification: ['## 具体实施方式', '', '样条轮廓的零件1。'].join('\n'),
      figureInput: {
        figure_type: 'mechanical.structure',
        figure_number: 1,
        model_path: SPLINE_FIXTURE,
        views: ['front', 'top'],
        show_hidden: true,
        callouts: [{ numeral: '1', label: '样条件', point3d: [10, 0, 10], model: 0 }],
      },
      structureEdgePolicy: { dropEdgeKinds: ['seam'] },
    })
    const reports = result.built.projectionSvgs ?? []
    expect(reports.length).toBeGreaterThan(0)
    expect(reports.some(report => report.removed.some(item => item.kind === 'seam' && item.count > 0))).toBe(true)
    for (const report of reports) {
      expect(report.originalRef.ref).not.toBe(report.processedRef.ref)
      for (const ref of [report.originalRef, report.processedRef]) {
        const text = readFileSync(join(result.caseDir, ref.ref), 'utf8')
        expect(sha256Hex(text)).toBe(ref.sha256)
      }
      const original = readFileSync(join(result.caseDir, report.originalRef.ref), 'utf8')
      const processed = readFileSync(join(result.caseDir, report.processedRef.ref), 'utf8')
      const curves = original.match(/data-dsh-edge-kind="curve"/g)?.length ?? 0
      expect(processed.match(/data-dsh-edge-kind="curve"/g)?.length ?? 0).toBe(curves)
      expect(processed.match(/data-dsh-edge-kind="outline"/g)?.length ?? 0).toBe(
        original.match(/data-dsh-edge-kind="outline"/g)?.length ?? 0,
      )
      expect(processed).not.toContain('data-dsh-edge-kind="seam"')
    }
    expect(result.artifact.supportingEvidence.filter(ref => ref.ref.endsWith('.original.svg'))).toHaveLength(reports.length)
    expect(result.artifact.supportingEvidence.filter(ref => ref.ref.endsWith('.processed.svg'))).toHaveLength(reports.length)
  }, TIMEOUT)

})
