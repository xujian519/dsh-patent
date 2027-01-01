/**
 * 草稿渲染器注册表：按规范图型 id 与输入形状把结构化输入渲染成草稿图。
 *
 * 注册两类渲染器：内置矢量渲染器（直绘图型，复用 `buildVectorFigure` 与
 * `vectorFigureSvg`，产出未落版图形 SVG）；Open CAD Studio 渲染器（机械剖视、电路、
 * 曲线三种规范图型，输入为带角色的绘制图元 `{entities, base_drawing_path?}`，经 P3
 * 的 `--serve` 端口存中间 DXF 并出 A4 附图页；`base_drawing_path` 打开客户 DWG/DXF
 * 底图在其上绘制、不改写底图）。图元角色按图型裁剪：剖视允许剖面线与中心线，电路与
 * 曲线只允许墨线、标号、引线与标注；图号（caption）由渲染端在图形正下方自画。
 * 渲染发现与合规检查项到草稿发现严重度的映射也收在这里。
 * @module @deepseek-ai/dsh-patent-tools/tool/draft-render
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { isRecord } from '@deepseek-ai/dsh-value'
import { renderOcsDrawingSvg } from '../figure/cad-base-drawing-adapter-runtime.ts'
import type { DrawingComplianceCheck } from '../figure/compliance.ts'
import type { ResolvedStyle } from '../figure/drawing-style.ts'
import type { FigureDraftFinding } from '../figure/draft.ts'
import { OcsDrawingError, lowerOcsDrawing } from '../figure/ocs-drawing-port.ts'
import type { OcsDrawingEntity, OcsLayerRole } from '../figure/ocs-drawing-port.ts'
import { boundsOfPoints } from '../figure/primitives/mm-primitives.ts'
import type { MmPoint } from '../figure/primitives/mm-primitives.ts'
import type { RenderCheckReport } from '../figure/render-check.ts'
import { DEFAULT_CAPTION_GAP_MM } from '../figure/submission-page.ts'
import type { SubprocessSpawner } from '../figure/subprocess-render.ts'
import { buildVectorFigure } from '../figure/vector-figure-build.ts'
import type {
  AppearanceFigureJson,
  CircuitFigureJson,
  PlotFigureJson,
  SectionFigureJson,
  SequenceFigureJson,
  VectorFigureJsonInput,
  VectorFigureType,
} from '../figure/vector-figure-build.ts'
import { VectorFigureError, vectorFigureSvg } from '../figure/vector-figure.ts'
import { toFigureType, vectorTitle } from './figure-input.ts'

/** 草稿渲染输入不合法、图型尚未接入草稿路线，或渲染/环境失败。 */
export class DraftRenderError extends HarnessError {
  /** 稳定错误分类。 */
  declare readonly code: 'invalid-input' | 'setup-required' | 'render-failed' | 'aborted'

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: 'invalid-input' | 'setup-required' | 'render-failed' | 'aborted', message: string) {
    super(message, code)
  }
}

/** Open CAD Studio 绘制端口注入：subprocess 服务、可执行路径覆盖与单次超时。 */
export type DraftOcsPort = {
  /** 宿主 subprocess 服务（只需 `spawn`）。 */
  readonly subprocess: SubprocessSpawner
  /** OpenCADStudio 可执行路径覆盖。 */
  readonly executable?: string
  /** 单次绘制-保存-出图超时（毫秒）。 */
  readonly renderTimeoutMs?: number
}

/** 草稿渲染输出路径：SVG 附图页与 OCS 中间 DXF。 */
export type DraftRenderOutputs = {
  /** 草稿 SVG 附图页路径。 */
  readonly svgPath: string
  /** OCS 中间 DXF 路径（矢量渲染器不使用）。 */
  readonly dxfPath: string
}

/** 草稿渲染请求：规范图型 id、结构化输入、体例参数与文件型渲染器所需上下文。 */
export type DraftRenderRequest = {
  /** 规范图型 id。 */
  readonly typeId: DrawingTypeId
  /** 图型的结构化输入（来自模型 JSON，由渲染器校验）。 */
  readonly input: Readonly<Record<string, unknown>>
  /** 解析后的体例；缺省用内置体例默认。 */
  readonly style?: ResolvedStyle
  /** 部署的图面文字字号（毫米）；缺省用图型默认。 */
  readonly fontMm?: number
  /** 引线走廊净距（毫米）。 */
  readonly leaderClearanceMm?: number
  /** 剖视图必须给出剖切位置符号。 */
  readonly requireCuttingMarks?: boolean
  /** 案卷目录（`base_drawing_path` 的相对基准与围栏根）。 */
  readonly caseDir: string
  /** 渲染输出路径。 */
  readonly outputs: DraftRenderOutputs
  /** 图号文字（如「图1」）；给出时 OCS 渲染器在图形正下方自画。 */
  readonly caption?: string
  /** 图号字高（毫米）。 */
  readonly captionFontMm: number
  /** Open CAD Studio 绘制端口；OCS 渲染器必需。 */
  readonly ocs?: DraftOcsPort
  /** 调用方取消信号。 */
  readonly signal?: AbortSignal
}

/** 草稿渲染产物：未落版图形 SVG（交给工具落版），或已落版附图页（OCS 出图）。 */
export type DraftRenderProduct =
  | {
    /** 未落版图形 SVG，由草稿工具落版并复核。 */
    readonly kind: 'figure'
    /** 图形 SVG 文本。 */
    readonly svg: string
    /** 渲染器给出的提示。 */
    readonly warnings: readonly string[]
  }
  | {
    /** 已落版的 A4 附图页 SVG（OCS 出图，已写盘并通过端口后置校验）。 */
    readonly kind: 'page'
    /** 附图页 SVG 文本。 */
    readonly svg: string
    /** 中间 DXF 路径。 */
    readonly dxfPath: string
    /** 渲染器给出的提示。 */
    readonly warnings: readonly string[]
  }

/** 草稿渲染器：一个规范图型族到草稿图的映射。 */
export type DraftRenderer = (request: DraftRenderRequest) => DraftRenderProduct | Promise<DraftRenderProduct>

/** 图型到渲染器的登记项。 */
export type DraftRendererEntry = {
  /** 渲染器标识（报错与测试用）。 */
  readonly id: string
  /** 该渲染器承接的规范图型 id。 */
  readonly typeIds: readonly DrawingTypeId[]
  /** 输入形状是否属于该渲染器。 */
  readonly accepts: (input: Readonly<Record<string, unknown>>) => boolean
  /** 渲染入口。 */
  readonly render: DraftRenderer
}

/** 规范图型 id 到矢量图型名的映射（直绘图型）。 */
const VECTOR_LEGACY_TYPES: Readonly<Record<string, VectorFigureType>> = {
  'electrical.circuit': 'circuit',
  'mechanical.plot': 'plot',
  'mechanical.section': 'cross_section',
  'software.sequence': 'sequence_diagram',
  'appearance.view': 'appearance_view',
}

/** 矢量输入的判别键：任一项出现即走矢量渲染器。 */
const VECTOR_INPUT_KEYS: readonly string[] = ['sections', 'circuit', 'plot', 'sequence', 'appearance_views']

/** 各规范图型在 OCS 绘制输入里允许的角色。 */
const OCS_DRAWING_TYPE_ROLES: Readonly<Record<string, readonly OcsLayerRole[]>> = {
  'mechanical.section': ['ink', 'hatch', 'leader', 'numeral', 'centerline', 'annotation', 'caption'],
  'electrical.circuit': ['ink', 'leader', 'numeral', 'annotation', 'caption'],
  'mechanical.plot': ['ink', 'leader', 'numeral', 'annotation', 'caption'],
}

/**
 * 规范图型 id 对应的矢量图型名（直绘图型）。
 * @param typeId - 规范图型 id。
 * @returns 直绘图型的旧图型名；非直绘图型（或尚未接入草稿的图型）为 undefined。
 */
export function draftVectorLegacyType(typeId: DrawingTypeId): VectorFigureType | undefined {
  return VECTOR_LEGACY_TYPES[typeId]
}

/**
 * 草稿图型对应的文字净距判据图型名：直绘图型取旧图型名，其余取规范 id。
 * @param typeId - 规范图型 id。
 * @returns 供 `clearanceMmForFigure` 查询的图型名。
 */
export function draftClearanceType(typeId: DrawingTypeId): string {
  return draftVectorLegacyType(typeId) ?? typeId
}

/**
 * 读取并校验直绘图型的结构化输入。
 * @param input - 模型给出的 figure_input 对象。
 * @returns 已归一化的矢量输入与发明名称。
 * @throws DraftRenderError 字段类型不合法（`invalid-input`）。
 */
function readVectorInput(input: Readonly<Record<string, unknown>>): {
  vectorInput: VectorFigureJsonInput
  inventionName?: string
} {
  const circuit = input['circuit']
  const plot = input['plot']
  const sections = input['sections']
  const sequence = input['sequence']
  const appearanceViews = input['appearance_views']
  const requireExplicitHatch = input['require_explicit_hatch']
  const requireCuttingMarks = input['require_cutting_marks']
  const viewName = input['view_name']
  const inventionName = input['invention_name']
  const vectorInput: VectorFigureJsonInput = {
    ...(circuit === undefined ? {} : { circuit: requireObject(circuit, 'circuit') as CircuitFigureJson }),
    ...(plot === undefined ? {} : { plot: requireObject(plot, 'plot') as PlotFigureJson }),
    ...(sections === undefined ? {} : { sections: requireObject(sections, 'sections') as SectionFigureJson }),
    ...(sequence === undefined ? {} : { sequence: requireObject(sequence, 'sequence') as SequenceFigureJson }),
    ...(appearanceViews === undefined ? {} : { appearance_views: requireObject(appearanceViews, 'appearance_views') as AppearanceFigureJson }),
    ...(requireExplicitHatch === undefined ? {} : { require_explicit_hatch: requireBoolean(requireExplicitHatch, 'require_explicit_hatch') }),
    ...(requireCuttingMarks === undefined ? {} : { require_cutting_marks: requireBoolean(requireCuttingMarks, 'require_cutting_marks') }),
    ...(viewName === undefined ? {} : { view_name: requireString(viewName, 'view_name') }),
  }
  return {
    vectorInput,
    ...(inventionName === undefined ? {} : { inventionName: requireString(inventionName, 'invention_name') }),
  }
}

/**
 * 确认输入字段是 JSON 对象。
 * @param value - 候选值。
 * @param field - 错误消息里的字段名。
 * @returns 同一对象。
 * @throws DraftRenderError 不是对象时（`invalid-input`）。
 */
function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw new DraftRenderError('invalid-input', `figure_input.${field} 必须是对象`)
  return value
}

/**
 * 确认输入字段是字符串。
 * @param value - 候选值。
 * @param field - 错误消息里的字段名。
 * @returns 同一字符串。
 * @throws DraftRenderError 不是字符串时（`invalid-input`）。
 */
function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new DraftRenderError('invalid-input', `figure_input.${field} 必须是字符串`)
  return value
}

/**
 * 确认输入字段是布尔值。
 * @param value - 候选值。
 * @param field - 错误消息里的字段名。
 * @returns 同一布尔值。
 * @throws DraftRenderError 不是布尔值时（`invalid-input`）。
 */
function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new DraftRenderError('invalid-input', `figure_input.${field} 必须是布尔值`)
  return value
}

/**
 * 内置矢量渲染器：直绘图型走 `buildVectorFigure` 与 `vectorFigureSvg`。
 * @param request - 草稿渲染请求。
 * @returns 未落版图形 SVG 文本与图型提示。
 * @throws DraftRenderError 图型不是直绘图型或输入校验失败（`invalid-input`）。
 */
const renderVectorFigure: DraftRenderer = (request) => {
  const legacyType = draftVectorLegacyType(request.typeId)
  if (legacyType === undefined) {
    throw new DraftRenderError('invalid-input', `图型 ${request.typeId} 不是直绘图型，草稿矢量渲染器不承接`)
  }
  const { vectorInput, inventionName } = readVectorInput(request.input)
  let build
  try {
    build = buildVectorFigure(legacyType, {
      ...vectorInput,
      ...(request.fontMm === undefined ? {} : { defaultFontMm: request.fontMm }),
      ...(request.leaderClearanceMm === undefined ? {} : { leaderClearanceMm: request.leaderClearanceMm }),
      ...(request.requireCuttingMarks === undefined ? {} : { require_cutting_marks: request.requireCuttingMarks }),
    }, request.style)
  } catch (error) {
    if (error instanceof VectorFigureError) {
      throw new DraftRenderError('invalid-input', `${request.typeId} 输入校验失败：${error.message}`)
    }
    throw error
  }
  const svg = vectorFigureSvg(build.spec, vectorTitle(inventionName, toFigureType(legacyType), vectorInput.view_name))
  return { kind: 'figure', svg, warnings: [...build.warnings] }
}

/** 图元坐标包围盒（绘图单位）。 */
type DrawingBounds = {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
}

/**
 * 汇总已校验图元的坐标包围盒（圆与圆弧按半径外扩，文字只计插入点）。
 * @param entities - 已通过 `lowerOcsDrawing` 校验的图元。
 * @returns 坐标包围盒。
 * @throws DraftRenderError 图元没有可度量的坐标（`invalid-input`）。
 */
function drawingBounds(entities: readonly OcsDrawingEntity[]): DrawingBounds {
  const points: MmPoint[] = []
  for (const entity of entities) {
    switch (entity.type) {
      case 'line':
        points.push(entity.from, entity.to)
        break
      case 'polyline':
      case 'hatch':
        points.push(...(entity.type === 'polyline' ? entity.points : entity.boundary))
        break
      case 'circle':
      case 'arc':
        points.push(
          [entity.center[0] - entity.radius, entity.center[1] - entity.radius],
          [entity.center[0] + entity.radius, entity.center[1] + entity.radius],
        )
        break
      case 'text':
        points.push(entity.at)
        break
    }
  }
  const bounds = boundsOfPoints(points)
  if (!Number.isFinite(bounds.minX) || !Number.isFinite(bounds.maxX) || !Number.isFinite(bounds.minY) || !Number.isFinite(bounds.maxY)) {
    throw new DraftRenderError('invalid-input', 'entities 没有可度量的坐标')
  }
  return bounds
}

/**
 * 估算一行文字宽度（全角字符按字高、半角字符按 0.55 字高）。
 * @param text - 文字内容。
 * @param fontMm - 字高（毫米）。
 * @returns 估算宽度（毫米）。
 */
function estimateTextWidthMm(text: string, fontMm: number): number {
  let width = 0
  for (const char of text) {
    const code = char.codePointAt(0) as number
    width += code > 0x2e7f ? fontMm : fontMm * 0.55
  }
  return width
}

/**
 * 在图形正下方追加图号文字图元（`caption` 角色 → `DSH-CAPTION` 图层）。
 *
 * 坐标系按 CAD 的 WCS（y 向上）：图号基线落在图形包围盒下方 `间距 + 字高` 处，水平方向
 * 按估算字宽居中；空图号不追加。
 * @param entities - 已校验的绘制图元。
 * @param caption - 图号文字（如「图1」）。
 * @param fontMm - 图号字高（毫米）。
 * @returns 追加图号后的图元列表。
 * @throws DraftRenderError 图元没有可度量的坐标（`invalid-input`）。
 */
export function appendOcsCaption(
  entities: readonly OcsDrawingEntity[],
  caption: string,
  fontMm: number,
): readonly OcsDrawingEntity[] {
  if (caption.trim() === '') return entities
  const bounds = drawingBounds(entities)
  const width = estimateTextWidthMm(caption, fontMm)
  const x = (bounds.minX + bounds.maxX) / 2 - width / 2
  const y = bounds.minY - DEFAULT_CAPTION_GAP_MM - fontMm
  return [...entities, { type: 'text', role: 'caption', text: caption, at: [x, y], heightMm: fontMm }]
}

/**
 * Open CAD Studio 草稿渲染器：把带角色的绘制图元交给 `--serve` 端口绘制、存 DXF 并出 A4 SVG 页。
 * @param request - 草稿渲染请求。
 * @returns 已落版附图页与中间 DXF 路径。
 * @throws DraftRenderError 输入不合法、图型未登记 OCS 规则、缺端口或端口失败。
 */
const renderOcsDrawing: DraftRenderer = async (request) => {
  const allowed = OCS_DRAWING_TYPE_ROLES[request.typeId]
  if (allowed === undefined) {
    throw new DraftRenderError('invalid-input', `图型 ${request.typeId} 尚未登记 OCS 绘制规则`)
  }
  const rawEntities = request.input['entities']
  if (!Array.isArray(rawEntities)) {
    throw new DraftRenderError('invalid-input', `${request.typeId} 的 figure_input 必须包含 entities 数组`)
  }
  const entities = rawEntities as readonly OcsDrawingEntity[]
  try {
    lowerOcsDrawing(entities)
  } catch (error) {
    if (error instanceof OcsDrawingError) throw new DraftRenderError('invalid-input', error.message)
    /* v8 ignore next -- lowerOcsDrawing 只抛 OcsDrawingError；其余异常原样上抛 */
    throw error
  }
  for (const entity of entities) {
    if (!allowed.includes(entity.role)) {
      throw new DraftRenderError(
        'invalid-input',
        `${request.typeId} 不接受角色 ${entity.role}；允许：${allowed.join('/')}`,
      )
    }
  }
  const baseRaw = request.input['base_drawing_path']
  let baseDrawingPath: string | undefined
  if (baseRaw !== undefined) {
    if (typeof baseRaw !== 'string' || baseRaw.trim() === '') {
      throw new DraftRenderError('invalid-input', 'base_drawing_path 必须是非空路径字符串')
    }
    const resolved = resolveConfinedPath(baseRaw, request.caseDir, 'base_drawing_path', message => new DraftRenderError('invalid-input', message))
    if (!/\.(?:dwg|dxf)$/i.test(resolved)) {
      throw new DraftRenderError('invalid-input', `base_drawing_path 必须以 .dwg 或 .dxf 结尾：${baseRaw}`)
    }
    if (!existsSync(resolved)) {
      throw new DraftRenderError('invalid-input', `base_drawing_path 指向的底图不存在：${baseRaw}`)
    }
    baseDrawingPath = resolved
  }
  if (baseDrawingPath === undefined && !entities.some(entity => entity.role === 'ink')) {
    throw new DraftRenderError('invalid-input', `${request.typeId} 的 OCS 绘制输入至少需要一项 ink 角色图元（或在 base_drawing_path 底图上描画）`)
  }
  if (request.ocs === undefined) {
    throw new DraftRenderError(
      'setup-required',
      '草稿 OCS 绘制需要宿主 subprocess 服务（未挂载 @deepseek-ai/dsh-subprocess）；OpenCADStudio 缺失或版本不符时同样按安装/版本指引失败',
    )
  }
  const withCaption = request.caption === undefined
    ? entities
    : appendOcsCaption(entities, request.caption, request.captionFontMm)
  const outcome = await renderOcsDrawingSvg(request.ocs.subprocess, {
    entities: withCaption,
    svgPath: request.outputs.svgPath,
    dxfPath: request.outputs.dxfPath,
    ...(baseDrawingPath === undefined ? {} : { baseDrawingPath }),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  }, {
    ...(request.ocs.executable === undefined ? {} : { executable: request.ocs.executable }),
    ...(request.ocs.renderTimeoutMs === undefined ? {} : { renderTimeoutMs: request.ocs.renderTimeoutMs }),
  })
  if (!outcome.ok) {
    if (outcome.code === 'not_installed' || outcome.code === 'version_mismatch') {
      throw new DraftRenderError('setup-required', outcome.error)
    }
    if (outcome.code === 'aborted') throw new DraftRenderError('aborted', outcome.error)
    if (outcome.code === 'invalid_drawing') throw new DraftRenderError('invalid-input', outcome.error)
    throw new DraftRenderError('render-failed', outcome.error)
  }
  const svg = await readFile(outcome.svgPath, 'utf8')
  const warnings = outcome.usedDxfFallback ? ['客户底图经 --export 临时 DXF 回退打开'] : []
  return { kind: 'page', svg, dxfPath: outcome.dxfPath, warnings }
}

/** 内置草稿渲染器登记表：矢量渲染器与 Open CAD Studio 渲染器按输入形状分派。 */
export const DRAFT_RENDERERS: readonly DraftRendererEntry[] = [
  {
    id: 'vector',
    typeIds: Object.keys(VECTOR_LEGACY_TYPES),
    accepts: input => VECTOR_INPUT_KEYS.some(key => input[key] !== undefined),
    render: renderVectorFigure,
  },
  {
    id: 'ocs-drawing',
    typeIds: Object.keys(OCS_DRAWING_TYPE_ROLES),
    accepts: input => input['entities'] !== undefined,
    render: renderOcsDrawing,
  },
]

/**
 * 按规范图型 id 与输入形状查找草稿渲染器。
 * @param typeId - 规范图型 id。
 * @param input - 结构化输入（用于选择渲染器）。
 * @returns 承接该图型且接受该输入形状的渲染器登记项；没有匹配时为 undefined。
 */
export function findDraftRenderer(typeId: DrawingTypeId, input: Readonly<Record<string, unknown>>): DraftRendererEntry | undefined {
  return DRAFT_RENDERERS.find(entry => entry.typeIds.includes(typeId) && entry.accepts(input))
}

/**
 * 列出草稿路线支持的规范图型 id。
 * @returns 全部已登记渲染器的图型 id。
 */
export function draftRendererTypeIds(): readonly DrawingTypeId[] {
  return [...new Set(DRAFT_RENDERERS.flatMap(entry => entry.typeIds))]
}

/**
 * 把渲染复核发现映射为草稿发现：阻断级为 `error`，提示级为 `warning`，`not-measured` 为 `info` 并标未评估。
 * @param report - `checkFigureRendering` 的复核报告。
 * @returns 草稿发现列表。
 */
export function draftFindingsFromRenderCheck(report: RenderCheckReport): FigureDraftFinding[] {
  return report.findings.map((finding): FigureDraftFinding => {
    if (finding.check === 'not-measured') {
      // not-measured 是诚实降级（声明哪些事实没量测），不是图面缺陷：记为 info + notAssessed。
      return { check: finding.check, severity: 'info', message: finding.message, notAssessed: true }
    }
    return {
      check: finding.check,
      severity: finding.advisory === true ? 'warning' : 'error',
      message: finding.message,
    }
  })
}

/**
 * 把合规检查项映射为草稿发现，保留严重度与未评估标记。
 * @param checks - `drawingComplianceChecks` 的结果。
 * @returns 草稿发现列表。
 */
export function draftFindingsFromCompliance(checks: readonly DrawingComplianceCheck[]): FigureDraftFinding[] {
  return checks.map(check => ({
    check: check.id,
    severity: check.severity,
    message: check.message,
    ...(check.notAssessed === true ? { notAssessed: true } : {}),
  }))
}
