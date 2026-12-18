/**
 * 生成侧的 PDIR 制品构建：规范化输入 → PDIR-S → 说明书证据 → 语义审批 → PDIR-G → SVG → v2 artifact。
 *
 * 正式交付只接受这条通路：输入先编译成案件级语义，证据从说明书逐对象挂回，语义审批
 * 覆盖完整 PDIR-S，几何由 Solver 写出，SVG 只从 PDIR-G 序列化。任何一步失败都不产生
 * 部分制品，也不把旧 SVG 当作几何来源。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/artifact-build
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import {
  artifactRef,
  canonicalJson,
  contentDigest,
  resolveConfinedPath,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApprovalReceiptVerifier,
  CaseId,
  DrawingArtifact,
  DrawingArtifactEngine,
  DrawingStyleRef,
  FigureContentIdentity,
  FigureId,
  PdirGeometry,
  PdirSemantic,
  PdirIssue,
  RendererAdapterId,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { createUnconfinedArtifactStore, type ArtifactStore } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { ResolvedStyle } from '../drawing-style.ts'
import { buildApprovedDrawingArtifactV2 } from '../artifact.ts'
import type { DrawingArtifactV2BuildInput } from '../artifact.ts'
import { approveSemanticPdir } from '../semantics/approval.ts'
import { caseSemanticDigest } from './expectation.ts'
import { compilePdir, requirePdirPlugin } from './compile.ts'
import { attachSpecificationEvidence } from './evidence-supply.ts'
import type { MissingEvidenceObject } from './evidence-supply.ts'
import { renderPdirGeometry } from '../annotation/render.ts'
import { figureContentKindForType, resolveDrawingType } from '../registry.ts'
import { checkFigureRendering } from '../render-check.ts'
import type { RenderCheckReport } from '../render-check.ts'
import { solveFigure } from '../solver/solve.ts'
import type { TerminalFinding } from '../solver/terminal.ts'
import { FigureSolverError } from '../solver/contracts.ts'
import type { FigureSolverErrorCode } from '../solver/contracts.ts'
import { solveGraphvizFigure } from '../solver/graphviz.ts'
import { graphvizLayoutSourceFor } from '../solver/providers/graphviz.ts'
import { layoutProviderFor } from '../solver/providers/index.ts'
import { PatentToolError } from '../../error.ts'
import type { PatentToolErrorCode } from '../../error.ts'
import {
  currentPointerPath,
  publishCurrentPointer,
  readCurrentPointer,
  writeImmutableSource,
} from './source-store.ts'
import type { FigureSourceCurrentPointer, FigureSourcePointerRef } from './source-store.ts'

/** 生成侧正式制品的渲染环境版本；渲染器或序化规则变化时递增。 */
export const PDIR_ARTIFACT_ENGINE_VERSION = '2'

/** 图型能否进入正式求解；`reason` 说明缺什么。 */
export type PdirSolverReadiness = {
  readonly ready: boolean
  readonly reason?: string
}

/**
 * 判断图型在当前部署下能否完成正式求解。
 *
 * 与 {@link buildPdirFigureArtifact} 的求解分支同源：内置 provider 直接可求解；
 * Graphviz 图型还需要宿主注入布局渲染器；两者都没有的图型（如
 * `mechanical.structure` 与 `mechanical.assembly`）不能产出正式 artifact。prepare 用它让审批不签给一个
 * 必被 build 拒绝的输入。
 * @param typeId - 注册表规范图型 id。
 * @param hasRenderLayout - 部署是否注入了 Graphviz json 布局渲染器。
 * @returns 可求解性与缺失原因。
 */
export function pdirSolverReadiness(typeId: string, hasRenderLayout: boolean): PdirSolverReadiness {
  if (layoutProviderFor(typeId) !== undefined) return { ready: true }
  if (graphvizLayoutSourceFor(typeId) === undefined) {
    return {
      ready: false,
      reason: `图型 ${typeId} 没有 PDIR 求解器；build 会拒绝正式构建`,
    }
  }
  if (!hasRenderLayout) {
    return {
      ready: false,
      reason: `图型 ${typeId} 需要宿主注入 Graphviz 布局渲染器；当前部署未接线，build 会拒绝正式构建`,
    }
  }
  return { ready: true }
}

/**
 * 把图型 id 归一为注册表规范 id。
 *
 * 工具层已按 `figure_type` 归一，但库的直接调用方可能传已登记别名（如
 * `flowchart`）；按规范 id 分派的求解器、体例默认值与渲染器都要拿到同一个 id。
 * @param typeId - 调用方给出的图型 id（规范 id 或已登记别名）。
 * @returns 注册表规范 id。
 * @throws PatentToolError 图型未登记时。
 */
function canonicalTypeId(typeId: string): string {
  const resolution = resolveDrawingType(typeId)
  if (!resolution.ok) {
    throw new PatentToolError('invalid_tool_input', resolution.message, { tool: 'build_pdir_figure_artifact' })
  }
  return resolution.type.id
}

/**
 * 把库内写出的相对路径限制在根目录内。
 * @param path - 相对路径。
 * @param root - 根目录。
 * @param label - 面向调用方与模型的字段名。
 * @returns 根目录内的绝对路径。
 * @throws PatentToolError 路径越出根目录时。
 */
function confinedPath(path: string, root: string, label: string): string {
  return resolveConfinedPath(path, root, label, message => new PatentToolError(
    'invalid_tool_input',
    message,
    { tool: 'build_pdir_figure_artifact' },
  ))
}

/** 准备阶段的输入。 */
export type PreparePdirFigureInput = {
  readonly caseId: CaseId
  readonly figureNumber: number
  /** 面板后缀（FIG.1A → `A`）；给定时的图 id 与交付文件名都携带它。 */
  readonly panelSuffix?: string
  /** `generate_patent_figure` 写出的规范化输入；必须含 `figure_type`。 */
  readonly figureInput: Readonly<Record<string, JsonValue>>
  readonly typeId: string
  /** 申请类型；缺省 `invention`。 */
  readonly applicationType?: 'invention' | 'utility_model'
  /** 单图内容、来源与用途标识；缺省由规范化输入与图型推导。 */
  readonly figureContent?: FigureContentIdentity
  /** 说明书全文与稳定来源引用；缺省时所有对象都没有证据。 */
  readonly specification?: {
    readonly text: string
    readonly sourceRef: string
  }
}

/** 准备阶段的结果；不写盘、不审批。 */
export type PreparedPdirFigure = {
  readonly pdir: PdirSemantic
  readonly figureId: FigureId
  readonly typeId: string
  readonly semanticDigest: string
  readonly missing: readonly MissingEvidenceObject[]
  readonly issues: readonly PdirIssue[]
}

/**
 * 校验面板后缀：以字母开头，后接字母/数字/下划线/连字符，随后拼进图 id 与文件名。
 *
 * 首字符必须是字母：`fig-1` + `0` 会与图 10 的 `fig-10` 撞成同一图 id 与文件主干。
 * @param suffix - `panel_suffix` 或 undefined。
 * @returns 原值；未给出时 undefined。
 * @throws PatentToolError 后缀为空、含路径分隔符、以数字开头或其他非法字符时。
 */
export function assertPanelSuffix(suffix: string | undefined): string | undefined {
  if (suffix === undefined) return undefined
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(suffix)) {
    throw new PatentToolError(
      'invalid_tool_input',
      `panel_suffix 必须以字母开头，且只能包含字母/数字/下划线/连字符：${suffix}`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  return suffix
}

/**
 * 图 id：单图为 `fig-<n>`，面板为 `fig-<n><suffix>`（如 `fig-1A`）。
 * @param figureNumber - 图号。
 * @param panelSuffix - 已校验的面板后缀。
 * @returns 稳定图 id。
 */
export function pdirFigureId(figureNumber: number, panelSuffix?: string): FigureId {
  return `fig-${String(figureNumber)}${panelSuffix ?? ''}` as FigureId
}

/**
 * 交付与源文件主干名：单图为 `fig<n>`，面板为 `fig<n><suffix>`。
 * @param figureNumber - 图号。
 * @param panelSuffix - 已校验的面板后缀。
 * @returns 文件主干名。
 */
export function pdirFigureStem(figureNumber: number, panelSuffix?: string): string {
  return `fig${String(figureNumber)}${panelSuffix ?? ''}`
}

/**
 * 编译 PDIR-S 并挂回说明书证据。
 * @param input - 案件、图号、规范化输入与可选说明书。
 * @returns PDIR-S、图 id、语义摘要与证据缺口。
 * @throws PatentToolError 输入没有可用图型、图型未登记编译插件或编译失败时。
 */
export function preparePdirFigure(input: PreparePdirFigureInput): PreparedPdirFigure {
  if (typeof input.figureInput.figure_type !== 'string' || input.figureInput.figure_type === '') {
    throw new PatentToolError('invalid_tool_input', 'figure_input 缺少 figure_type；请先由 generate_patent_figure 写出规范化输入', { tool: 'build_pdir_figure_artifact' })
  }
  const typeId = canonicalTypeId(input.typeId)
  const panelSuffix = assertPanelSuffix(input.panelSuffix)
  const figureId = pdirFigureId(input.figureNumber, panelSuffix)
  let pdir: PdirSemantic
  try {
    pdir = compilePdir({
      caseId: input.caseId,
      applicationType: input.applicationType ?? 'invention',
      figures: [{
        figureId,
        figureNumber: input.figureNumber,
        typeId,
        input: input.figureInput,
      }],
    })
    const content = input.figureContent ?? deriveFigureContent(typeId, input.figureInput)
    pdir = {
      ...pdir,
      figures: pdir.figures.map(figure => figure.id === figureId ? { ...figure, content } : figure),
    }
  } catch (error) {
    throw new PatentToolError(
      'invalid_tool_input',
      /* v8 ignore next -- 编译插件只抛 Error；非 Error 是运行时缺陷。 */
      `PDIR 编译失败：${error instanceof Error ? error.message : String(error)}`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  const supplied = input.specification === undefined
    ? { pdir, missing: allObjectsMissing(pdir), issues: [] as readonly PdirIssue[] }
    : attachSpecificationEvidence(pdir, {
      specification: input.specification.text,
      sourceRef: input.specification.sourceRef,
    })
  return {
    pdir: supplied.pdir,
    figureId,
    typeId,
    semanticDigest: caseSemanticDigest(supplied.pdir),
    missing: supplied.missing,
    issues: supplied.issues,
  }
}

/**
 * 从规范化输入与图型推导单图内容、来源与用途标识。
 *
 * `mechanical.structure`/`mechanical.assembly` 的 `model_path*` 与剖视图的
 * `sections.source` 表示 CAD 来源；其他规范化输入由矢量管线生成。位图容器不在
 * PDIR 生成通路内，来源缺省为 `vector`。
 * @param typeId - 规范图型 id。
 * @param figureInput - 规范化旧输入。
 * @returns 单图标识；用途优先取 `view_name`，其次 `figure_description`，最后取内容类别。
 */
function deriveFigureContent(
  typeId: string,
  figureInput: Readonly<Record<string, JsonValue>>,
): FigureContentIdentity {
  const content = figureContentKindForType(typeId)
  const sections = figureInput.sections
  const hasCadSource = figureInput.model_path !== undefined
    || figureInput.model_paths !== undefined
    || (typeof sections === 'object' && sections !== null && !Array.isArray(sections)
      && (sections as Readonly<Record<string, JsonValue>>).source !== undefined)
  const source = hasCadSource ? 'cad-model' : 'vector'
  const viewName = figureInput.view_name
  const description = figureInput.figure_description
  const purpose = typeof viewName === 'string' && viewName.trim() !== ''
    ? viewName.trim()
    : typeof description === 'string' && description.trim() !== ''
      ? description.trim()
      : content
  return { content, source, purpose }
}

/** 没有说明书时，把所有待检查对象列入缺口。 */
function allObjectsMissing(pdir: PdirSemantic): MissingEvidenceObject[] {
  return [
    ...pdir.document.components.map(component => ({
      kind: 'component' as const,
      id: String(component.id),
      label: `部件 ${String(component.id)}`,
    })),
    ...pdir.document.relations.map(relation => ({
      kind: 'relation' as const,
      id: String(relation.id),
      label: `关系 ${String(relation.id)}`,
    })),
    ...pdir.figures.flatMap(figure => [
      ...figure.views.map(view => ({
        kind: 'view' as const,
        id: String(view.id),
        label: `图 ${String(figure.number)} 视图 ${String(view.id)}`,
      })),
      ...figure.annotations.map(annotation => ({
        kind: 'annotation' as const,
        id: String(annotation.id),
        label: `图 ${String(figure.number)} 标注 ${String(annotation.id)}`,
      })),
    ]),
  ]
}

/** 构建阶段的输入。 */
export type BuildPdirFigureArtifactInput = PreparePdirFigureInput & {
  readonly caseDir: string
  readonly outputDir: string
  readonly filename: string
  readonly style: ResolvedStyle
  readonly fontName: string
  readonly fontPt?: number
  /** DOT 布局引擎（Graphviz 图型使用）。 */
  readonly dotEngine: string
  readonly fontFiles: readonly { readonly family: string; readonly sha256: string }[]
  readonly receiptRef: string
  readonly approvals: ApprovalReceiptVerifier
  /** 把 DOT 渲染为 Graphviz `json` 布局文本；仅 Graphviz 图型需要。 */
  readonly renderLayout?: (dot: string, engine: string) => Promise<string>
  /** 制品存储；缺省不设根。生产调用点应传入绑定案卷根的受限实例。 */
  readonly store?: ArtifactStore
}

/** 构建结果；artifact 已写入案卷的内容寻址存储。 */
export type BuiltPdirFigureArtifact = {
  readonly artifact: DrawingArtifact
  readonly artifactRef: string
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly semanticDigest: string
  readonly svgText: string
  readonly svgSha256: string
  readonly svgPath: string
  readonly inputPath: string
  readonly geometryPath: string
  readonly geometrySha256: string
  readonly currentPointerPath: string
  /** 对交付 SVG 实跑的渲染复核；`chain.checkedSvgSha256` 指向此次复核的字节。 */
  readonly renderCheck: RenderCheckReport
  /** 布局阶段不进入几何的诊断（如端子检查失败项）。 */
  readonly warnings: readonly string[]
}

/** 构建侧的只读/写入工具标识。 */
const BUILD_TOOL = 'build_pdir_figure_artifact'

/**
 * 端子检查失败项 → 模型可见的交付警告。
 * @param findings - 布局阶段的端子诊断。
 * @returns 每条诊断一行警告。
 */
export function terminalFindingMessages(findings: readonly TerminalFinding[]): string[] {
  return findings.map(finding => `端子检查失败：${finding.message}`)
}

/**
 * 从规范化输入构建可正式交付的 v2 artifact。
 *
 * 语义 receipt 必须覆盖包含证据的 PDIR-S；几何由 Solver 重算，SVG 只由 PDIR-G
 * 序列化。输入、PDIR-G 与 SVG 都写入案卷的 `figure-sources/`，作为可重读证据。
 * @param input - 编译、审批、求解与写出所需参数。
 * @returns 新 artifact、引用与交付证据路径。
 * @throws PatentToolError 图型没有 PDIR 求解器、布局渲染失败或证据缺失时。
 * @throws FigureCapabilityError 语义审批未通过时。
 */
export async function buildPdirFigureArtifact(
  input: BuildPdirFigureArtifactInput,
): Promise<BuiltPdirFigureArtifact> {
  const panelSuffix = assertPanelSuffix(input.panelSuffix)
  const prepared = preparePdirFigure(input)
  const pointerPath = currentPointerPath(input.caseDir, input.figureNumber, panelSuffix)
  const basePointer = await readCurrentPointer(pointerPath, input.caseId, prepared.figureId)
  // 求解能力先于证据检查：图型没有求解器时，补充证据也不会让它可交付，
  // 错误应直指根因而不是先报一批无法补上的缺口。
  const solver = resolveSolver(prepared.typeId, input.renderLayout)
  if (prepared.missing.length > 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      `正式构建要求每个对象都有说明书证据；仍缺 ${String(prepared.missing.length)} 项：${prepared.missing
        .slice(0, 8)
        .map(item => item.label)
        .join('、')}${prepared.missing.length > 8 ? '…' : ''}`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  // `severity: 'blocking'` 是编译期给出的交付级结论（如同号异名）；正式构建必须执行它，
  // 否则该字段只剩展示作用，矛盾数据会随 artifact 一起交付。
  const blocking = prepared.issues.filter(issue => issue.severity === 'blocking')
  if (blocking.length > 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      `正式构建被阻断级 PDIR 事项阻止（${String(blocking.length)} 项）：${blocking
        .slice(0, 8)
        .map(issue => issue.message)
        .join('；')}`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  const approvals = { caseDir: input.caseDir, receiptRef: input.receiptRef, approvals: input.approvals }
  const approvedPdir = await approveSemanticPdir(prepared.pdir, approvals)
  const figure = requireFigure(approvedPdir, prepared.figureId)
  const { geometry, warnings: terminalWarnings } = await solvePdirGeometry(
    approvedPdir,
    prepared.figureId,
    solver,
    {
      fontName: input.fontName,
      ...(input.fontPt === undefined ? {} : { fontPt: input.fontPt }),
      dotEngine: input.dotEngine,
      style: input.style,
    },
  )

  const svgText = renderPdirGeometry(geometry, figure, input.style.style)
  const svgSha256 = sha256Hex(svgText)
  // 正式交付必须真的复核落版 SVG：`chain.checkedSvgSha256` 只有在复核读取过这些
  // 字节时才成立，不能把 delivered 哈希复制过来充数。落版阶段已用同一安全检查
  // 拒绝不安全结构，复核读到不可扫描的字节属于渲染器不变量漂移，按缺陷上抛。
  const renderCheck = checkFigureRendering(svgText)
  const geometryText = canonicalJson(geometry)
  const geometrySha256 = sha256Hex(geometryText)
  const sources = await persistFigureSources({
    input,
    panelSuffix,
    geometryText,
    geometrySha256,
    svgText,
    svgSha256,
  })
  const engine: DrawingArtifactEngine = {
    renderer: engineRenderer(prepared.typeId),
    ...(solver.kind === 'graphviz' ? { flavor: 'wasm' as const } : {}),
    version: PDIR_ARTIFACT_ENGINE_VERSION,
    environment: {
      fontFiles: [...input.fontFiles],
      platform: process.platform,
    },
  }
  const styleRef: DrawingStyleRef = {
    id: input.style.style.id,
    version: input.style.style.version,
    digest: input.style.digest,
    chain: input.style.chain,
    overrides: input.style.overrides,
  }
  const supportingEvidence: SourceContentRef[] = [
    { ref: sources.inputRef, sha256: sources.inputSha256, mediaType: 'application/json' },
    { ref: sources.svgRef, sha256: svgSha256, mediaType: 'image/svg+xml' },
  ]
  const buildInput: DrawingArtifactV2BuildInput = {
    pdir: approvedPdir,
    figureId: prepared.figureId,
    styleRef,
    engine,
    configDigest: contentDigest({
      typeId: prepared.typeId,
      styleDigest: input.style.digest,
      fontName: input.fontName,
      ...(input.fontPt === undefined ? {} : { fontPt: input.fontPt }),
      dotEngine: input.dotEngine,
    }),
    ruleVersion: PDIR_ARTIFACT_ENGINE_VERSION,
    chain: { checkedSvgSha256: svgSha256, deliveredSvgSha256: svgSha256 },
    supportingEvidence,
    geometryContent: {
      ref: sources.geometryRef,
      sha256: geometrySha256,
      mediaType: 'application/json',
    },
  }
  const artifact = await buildApprovedDrawingArtifactV2(buildInput, approvals)
  const ref = artifactRef(artifact)
  const store = input.store ?? createUnconfinedArtifactStore()
  const stored = await store.putContentAddressed(input.caseDir, 'drawing_artifact', canonicalJson(artifact))
  /* v8 ignore next -- 内容寻址存储与 artifactRef 使用同一 canonical JSON 摘要。 */
  if (stored.ref !== ref) {
    throw new PatentToolError('tool_execution_failed', `artifact 引用不一致：${ref} / ${stored.ref}`, { tool: BUILD_TOOL })
  }
  const pointer: FigureSourceCurrentPointer = {
    version: 1,
    caseId: input.caseId,
    figureId: prepared.figureId,
    figureNumber: input.figureNumber,
    ...(panelSuffix === undefined ? {} : { panelSuffix }),
    artifactRef: ref,
    artifactDigest: artifact.digests.artifactDigest,
    sources: {
      input: { ref: sources.inputRef, sha256: sources.inputSha256 },
      geometry: { ref: sources.geometryRef, sha256: geometrySha256 },
      svg: { ref: sources.svgRef, sha256: svgSha256 },
      ...(sources.specificationPointer === undefined ? {} : { specification: sources.specificationPointer }),
    },
  }
  await publishCurrentPointer(pointerPath, pointer, basePointer?.artifactRef)
  return {
    artifact,
    artifactRef: ref,
    figureId: prepared.figureId,
    figureNumber: input.figureNumber,
    semanticDigest: prepared.semanticDigest,
    svgText,
    svgSha256,
    svgPath: sources.svgPath,
    inputPath: sources.inputPath,
    geometryPath: sources.geometryPath,
    geometrySha256,
    currentPointerPath: pointerPath,
    renderCheck,
    warnings: terminalWarnings,
  }
}

/** 已写入并校验的构建来源与交付 SVG 路径。 */
type PersistedFigureSources = {
  readonly inputRef: string
  readonly inputSha256: string
  readonly inputPath: string
  readonly geometryRef: string
  readonly geometryPath: string
  readonly svgRef: string
  readonly svgPath: string
  readonly specificationPointer?: FigureSourcePointerRef
}

/**
 * 写出一次构建的不可变来源与交付 SVG；来源先写入并校验，随后才由调用方发布 artifact。
 * @param args - 构建输入、面板后缀与已求解的几何/SVG 文本和摘要。
 * @returns 来源引用、绝对路径与可选的说明书来源指针。
 */
async function persistFigureSources(args: {
  readonly input: BuildPdirFigureArtifactInput
  readonly panelSuffix: string | undefined
  readonly geometryText: string
  readonly geometrySha256: string
  readonly svgText: string
  readonly svgSha256: string
}): Promise<PersistedFigureSources> {
  const { input, panelSuffix } = args
  const inputText = canonicalJson({
    ...input.figureInput,
    figure_number: input.figureNumber,
    ...(panelSuffix === undefined ? {} : { panel_suffix: panelSuffix }),
  })
  const inputSha256 = sha256Hex(inputText)
  const inputRef = `figure-sources/${inputSha256}.input.json`
  const geometryRef = `figure-sources/${args.geometrySha256}.geometry.json`
  const svgRef = `figure-sources/${args.svgSha256}.svg`
  const inputPath = confinedPath(inputRef, input.caseDir, '输入来源')
  const geometryPath = confinedPath(geometryRef, input.caseDir, '几何来源')
  const svgSourcePath = confinedPath(svgRef, input.caseDir, 'SVG 来源')
  const svgPath = confinedPath(`${input.filename}.pdir.svg`, input.outputDir, '交付文件名')
  const specPath = input.specification === undefined
    ? undefined
    : confinedPath(input.specification.sourceRef, input.caseDir, '说明书来源')
  await Promise.all([
    writeImmutableSource(inputPath, inputText, inputSha256, '输入来源'),
    writeImmutableSource(geometryPath, args.geometryText, args.geometrySha256, '几何来源'),
    writeImmutableSource(svgSourcePath, args.svgText, args.svgSha256, 'SVG 来源'),
  ])
  let specificationPointer: FigureSourcePointerRef | undefined
  /* v8 ignore else -- 正式构建要求每个对象都有证据；缺说明书时已在写入前拒绝。 */
  if (input.specification !== undefined && specPath !== undefined) {
    const specSha256 = sha256Hex(input.specification.text)
    await writeImmutableSource(specPath, input.specification.text, specSha256, '说明书来源')
    specificationPointer = { ref: input.specification.sourceRef, sha256: specSha256 }
  }
  await mkdir(input.outputDir, { recursive: true })
  await writeFile(svgPath, args.svgText, 'utf8')
  return {
    inputRef,
    inputSha256,
    inputPath,
    geometryRef,
    geometryPath,
    svgRef,
    svgPath,
    ...(specificationPointer === undefined ? {} : { specificationPointer }),
  }
}

/** 已接线的 PDIR 求解器。 */
type PdirSolver =
  | { readonly kind: 'builtin'; readonly provider: NonNullable<ReturnType<typeof layoutProviderFor>> }
  | { readonly kind: 'graphviz'; readonly renderLayout: (dot: string, engine: string) => Promise<string> }

/**
 * 解析图型的求解器；不可求解时 fail loud。
 * @param typeId - 注册表规范图型 id。
 * @param renderLayout - 部署注入的 Graphviz 布局渲染器。
 * @returns 已接线的求解器。
 * @throws PatentToolError 图型没有求解器，或 Graphviz 渲染器未接线时。
 */
function resolveSolver(typeId: string, renderLayout: BuildPdirFigureArtifactInput['renderLayout']): PdirSolver {
  const provider = layoutProviderFor(typeId)
  if (provider !== undefined) return { kind: 'builtin', provider }
  if (graphvizLayoutSourceFor(typeId) === undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      `图型 ${typeId} 没有 PDIR 求解器；原始 DOT 与内置模板不支持正式 artifact`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  if (renderLayout === undefined) {
    throw new PatentToolError(
      'setup_required',
      'Graphviz 图型需要宿主注入 json 布局渲染器；当前部署未接线',
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  return { kind: 'graphviz', renderLayout }
}

/**
 * 按求解器求 PDIR-G，返回几何与布局阶段的诊断。
 * @param pdir - 已审批的 PDIR-S。
 * @param figureId - 图 id。
 * @param solver - 已接线的求解器。
 * @param options - 字体与布局引擎。
 * @returns PDIR-G 与模型可见警告。
 */
/** PDIR-G 求解参数。 */
type SolvePdirOptions = {
  readonly fontName: string
  readonly fontPt?: number
  readonly dotEngine: string
  readonly style: ResolvedStyle
}

/**
 * 求解 PDIR-G，并把求解失败映射成带恢复路径的工具失败。
 * @param pdir - 已审批的 PDIR-S。
 * @param figureId - 待求解的图。
 * @param solver - 图型求解器。
 * @param options - 字体、DOT 引擎与解析后的体例。
 * @returns PDIR-G 与布局阶段的诊断。
 * @throws PatentToolError 求解失败时。
 */
async function solvePdirGeometry(
  pdir: PdirSemantic,
  figureId: FigureId,
  solver: PdirSolver,
  options: SolvePdirOptions,
): Promise<{ readonly geometry: PdirGeometry; readonly warnings: readonly string[] }> {
  try {
    if (solver.kind === 'builtin') {
      const solved = solveFigure(pdir, figureId, solver.provider, options.style)
      return { geometry: solved.geometry, warnings: terminalFindingMessages(solved.terminalFindings) }
    }
    const geometry = await solveGraphvizFigure(
      pdir,
      figureId,
      { fontName: options.fontName, ...(options.fontPt === undefined ? {} : { fontPt: options.fontPt }) },
      dot => solver.renderLayout(dot, options.dotEngine),
      options.style,
    )
    return { geometry, warnings: [] }
  } catch (error) {
    /* v8 ignore next -- 内置求解器与 Graphviz 求解器把每个失败都包装成 FigureSolverError */
    if (error instanceof FigureSolverError) throw solverToolError(error)
    /* v8 ignore next -- 非求解错误的重抛属于不变量漂移 */
    throw error
  }
}

/** 求解失败类别到工具失败码的映射；渲染能力缺失与取消保留各自的恢复路径。 */
const SOLVER_TOOL_CODES: Readonly<Record<FigureSolverErrorCode, PatentToolErrorCode>> = {
  'figure-missing': 'invalid_tool_input',
  'layout-invalid': 'invalid_tool_input',
  'renderer-not-installed': 'setup_required',
  'render-failed': 'tool_execution_failed',
  aborted: 'tool_aborted',
}

/**
 * 求解失败类别 → 工具失败码；渲染能力缺失与取消保留各自的恢复路径。
 * @param error - 求解器抛出的分类失败。
 * @returns 带 `solverCode` 上下文的工具失败。
 */
function solverToolError(error: FigureSolverError): PatentToolError {
  const code = SOLVER_TOOL_CODES[error.code]
  return new PatentToolError(code, error.message, {
    tool: 'build_pdir_figure_artifact',
    solverCode: error.code,
  })
}

/** 按图型选择 artifact 的渲染器标识。 */
function engineRenderer(typeId: string): RendererAdapterId {
  return graphvizLayoutSourceFor(typeId) === undefined ? 'svg-emitter' : 'graphviz'
}

/** 取图；编译结果已保证存在。 */
function requireFigure(pdir: PdirSemantic, figureId: FigureId): PdirSemantic['figures'][number] {
  const figure = pdir.figures.find(candidate => candidate.id === figureId)
  /* v8 ignore next -- compilePdir 只产出一张刚命名的图；缺失属于运行时缺陷。 */
  if (figure === undefined) throw new PatentToolError('invalid_tool_input', `PDIR 中没有图 ${String(figureId)}`, { tool: 'build_pdir_figure_artifact' })
  return figure
}

/**
 * 读取规范化输入文件并校验 JSON 对象。
 * @param path - 输入文件路径。
 * @param expectedSha256 - `generate_patent_figure` 报告的输入摘要；给定时校验文件字节未变。
 * @returns JSON 对象。
 * @throws PatentToolError 文件不可读、摘要不符或不是 JSON 对象时。
 */
export async function readFigureInputJson(
  path: string,
  expectedSha256?: string,
): Promise<Readonly<Record<string, JsonValue>>> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    throw new PatentToolError(
      'file_not_found',
      /* v8 ignore next -- readFile 只以 Error 拒绝。 */
      `figure_input 不可读：${path}：${error instanceof Error ? error.message : String(error)}`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  if (expectedSha256 !== undefined) {
    const actual = sha256Hex(text)
    if (actual !== expectedSha256) {
      throw new PatentToolError(
        'invalid_tool_input',
        `figure_input 在生成后被修改：期望摘要 ${expectedSha256}，实际 ${actual}；请重新运行 generate_patent_figure 或传当前输入的摘要`,
        { tool: 'build_pdir_figure_artifact' },
      )
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new PatentToolError(
      'invalid_tool_input',
      /* v8 ignore next -- JSON.parse 只抛 SyntaxError。 */
      `figure_input 不是合法 JSON：${path}：${error instanceof Error ? error.message : String(error)}`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PatentToolError('invalid_tool_input', `figure_input 必须是 JSON 对象：${path}`, { tool: 'build_pdir_figure_artifact' })
  }
  return parsed as Readonly<Record<string, JsonValue>>
}

/**
 * 解析并校验输入里的图型；返回注册表规范 id。
 * @param figureInput - 规范化输入。
 * @returns 规范图型 id。
 * @throws PatentToolError 图型缺失或未登记时。
 */
export function resolveFigureInputType(figureInput: Readonly<Record<string, JsonValue>>): string {
  const declared = figureInput.figure_type
  if (typeof declared !== 'string' || declared === '') {
    throw new PatentToolError('invalid_tool_input', 'figure_input 缺少 figure_type', { tool: 'build_pdir_figure_artifact' })
  }
  try {
    return requirePdirPlugin(declared).typeId
  } catch (error) {
    throw new PatentToolError(
      'invalid_tool_input',
      /* v8 ignore next -- 注册表只抛 PdirCompileError。 */
      `figure_input 的图型没有 PDIR 编译插件：${declared}：${error instanceof Error ? error.message : String(error)}`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
}

/**
 * 计算说明书的稳定来源引用；prepare 与 build 必须得到同一字符串。
 * @param specification - 说明书全文。
 * @returns 相对案卷目录的来源引用。
 */
export function specificationSourceRef(specification: string): string {
  return `figure-sources/specification.${sha256Hex(specification)}.md`
}
