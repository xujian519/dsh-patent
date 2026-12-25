/**
 * FreeCAD 结构/装配投影的 PDIR-G 求解：调用宿主注入的 FreeCAD 端口，把 manifest
 * 与每个视图的 SVG 转成带归属、可重算、逐视图锚点的毫米几何。
 *
 * 视图按 manifest 的 bbox 排成网格后用同一画布输出；每个图元的归属来自脚本的
 * 路径归属（`pathOwners`）、件号索引与视图 id，不按 SVG 顺序猜。锚点沿用
 * `freeCadViewAnchors`，且每个视图独立记录脚本射线消隐结论；没有证据时保持
 * `not_assessed`。
 * @module @deepseek-ai/dsh-patent-tools/figure/freecad-pdir
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage } from '@deepseek-ai/dsh-value'
import type {
  ComponentId,
  Geometry,
  GeometryAnchor,
  GeometryLineStyle,
  GeometryTextAnchor,
  PdirDocument,
  PdirFigure,
  PdirGeometry,
  PdirSemantic,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { translateSvgPathData } from './svg-path-transform.ts'
import { FigureSolverError } from './solver/contracts.ts'
import { freeCadViewAnchors } from './solver/providers/freecad.ts'
import {
  DEFAULT_STRUCTURE_VIEWS,
  structureDetailSvgFilename,
  structureSvgFilename,
  type StructureAnchorCandidate,
  type StructureViewName,
} from './freecad-structure-script.ts'
import {
  applyStructureEdgePolicy,
  normalizeStructureEdgePolicy,
  type StructureEdgeKind,
  type StructureEdgePolicy,
  type StructureNonTechnicalEdgeKind,
} from './structure-edge-policy.ts'
import { assertFigureLayout } from './solver/validate.ts'
import type {
  StructureRenderPort,
  StructureRenderSpec,
} from './freecad-renderer.ts'
import { resolveAutoViewCenterlines } from './structure-auto-centerlines.ts'
import type { AutoCenterlineCylinder } from './structure-auto-centerlines.ts'
import type { StructureCenterline } from './structure-svg-postprocess.ts'
import type { ResolvedStyle } from './primitives/drawing-style.ts'
import type {
  AssemblyPayload,
  ProjectionPayloadSemantics,
  StructurePayload,
} from './pdir/payload-electrical-mechanical.ts'

/** 投影视图的 manifest 条目（脚本产物，按外部文件边界校验）。 */
export type FreeCadManifestView = {
  readonly name: string
  readonly kind: 'view' | 'detail'
  readonly bbox: readonly [number, number, number, number]
  readonly anchors: readonly FreeCadManifestAnchor[]
  readonly warnings?: readonly string[]
  readonly pathOwners?: readonly (number | null)[]
  readonly cylinders?: readonly AutoCenterlineCylinder[]
  readonly base?: string
  readonly center3d?: readonly number[]
  readonly radiusMm?: number
  readonly scale?: number
  readonly reference?: string
}

/** manifest 锚点：件号、所属零件下标、2D 投影点与脚本可见性。 */
export type FreeCadManifestAnchor = {
  readonly numeral: string
  readonly label?: string
  readonly callout?: number
  readonly model: number | null
  readonly point2d: readonly [number, number]
  readonly visibility?: 'visible' | 'occluded' | 'not_assessed'
}

/** freecad-structure 脚本写出的 manifest。 */
export type FreeCadStructureManifest = {
  readonly figureNumber: number
  readonly modelPaths: readonly string[]
  readonly generator?: string
  readonly views: readonly FreeCadManifestView[]
  readonly modelWarnings?: readonly string[]
}

/** 正式求解请求。 */
export type FreeCadProjectionSolveInput = {
  /** 已审批的案件级 PDIR-S。 */
  readonly pdir: PdirSemantic
  /** 待求解的图；图型必须是结构线稿或装配图。 */
  readonly figure: PdirFigure
  /** 模型文件绝对路径，顺序与载荷 `modelPaths` 一致。 */
  readonly resolvedModelPaths: readonly string[]
  /** 仅来源绑定解析路径传入的逐 callout 候选；缺省保持旧锚点行为。 */
  readonly anchorCandidatesByCallout?: readonly (readonly StructureAnchorCandidate[])[]
  /** FreeCAD 中间产物目录（由调用方创建/清理）。 */
  readonly outputDir: string
  /** 解析后的体例；端子/引线使用其线宽。 */
  readonly style: ResolvedStyle
  /** 宿主注入的 FreeCAD 投影端口。 */
  readonly render: StructureRenderPort
  /** 调用方取消信号。 */
  readonly signal?: AbortSignal
  /** 可选轮廓策略；缺省不标注边类别并保持原始 SVG 字节。 */
  readonly edgePolicy?: StructureEdgePolicy
}

/** 单视图原投影与处理后 SVG，以及按类别统计的删除结果。 */
export type StructureProjectionSvg = {
  readonly viewName: string
  readonly originalText: string
  readonly processedText: string
  readonly removed: readonly { readonly kind: StructureNonTechnicalEdgeKind; readonly count: number }[]
}

/** FreeCAD 投影求解生成的 PDIR-G、告警、来源清单与可选轮廓处理证据。 */
export type FreeCadProjectionSolveResult = {
  readonly geometry: PdirGeometry
  readonly warnings: readonly string[]
  readonly manifest: FreeCadStructureManifest
  /** 仅在显式轮廓策略下记录；保留原投影与处理后 SVG 供 CAS 存档。 */
  readonly projectionSvgs?: readonly StructureProjectionSvg[]
}

/** 投影图型 id 联合。 */
export type ProjectionDrawingType = 'mechanical.structure' | 'mechanical.assembly'

/** 一个视图在 PDIR-G 共享画布上的放置位置。 */
type ViewPlacement = {
  readonly x: number
  readonly y: number
}

/** SVG 中待定角色的几何图元。 */
type ParsedPrimitive = {
  readonly kind: 'path' | 'line' | 'circle' | 'polyline' | 'text'
  readonly roleAttr?: string
  readonly edgeKind?: StructureEdgeKind
  readonly callout?: number
  readonly detail?: number
  readonly strokeWidth?: number
  readonly shape: Geometry['shape']
  readonly textAnchor?: GeometryTextAnchor
}

/** SVG 分组上下文：累积平移与继承线宽。 */
type SvgContext = {
  readonly dx: number
  readonly dy: number
  readonly strokeWidth?: number
}

/** 取消信号是否已触发（独立函数避免 TS 对属性做控制流窄化）。 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/** 读取投影图型载荷。 */
function readProjectionPayload(figure: PdirFigure): ProjectionPayloadSemantics {
  if (figure.typeId === 'mechanical.assembly') {
    const payload = figure.payload as Partial<AssemblyPayload>
    if (payload.version !== 1 || payload.assembly === undefined) {
      throw new FigureSolverError('layout-invalid', `图 ${figure.id} 的装配载荷不合法`)
    }
    return payload.assembly
  }
  const payload = figure.payload as Partial<StructurePayload>
  if (payload.version !== 1 || payload.structure === undefined) {
    throw new FigureSolverError('layout-invalid', `图 ${figure.id} 的结构载荷不合法`)
  }
  return payload.structure
}

/** 判断值是否为非数组对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 读取有限数。 */
function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 读取 2D 点。 */
function readPair(value: unknown): readonly [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined
  const x = finite(value[0])
  const y = finite(value[1])
  return x === undefined || y === undefined ? undefined : [x, y]
}

/** 读取 4 元组 bbox。 */
function readBbox(value: unknown): readonly [number, number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 4) return undefined
  const numbers = value.map(finite)
  if (numbers.some(item => item === undefined)) return undefined
  const [x, y, width, height] = numbers as [number, number, number, number]
  if (width <= 0 || height <= 0) return undefined
  return [x, y, width, height]
}

/** 解析并校验 manifest JSON。 */
function parseManifest(text: string): FreeCadStructureManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new FigureSolverError('render-failed', 'FreeCAD manifest 不是合法 JSON')
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['views']) || !Array.isArray(parsed['modelPaths'])) {
    throw new FigureSolverError('render-failed', 'FreeCAD manifest 缺少 views 或 modelPaths')
  }
  const figureNumber = finite(parsed['figureNumber'])
  if (figureNumber === undefined) {
    throw new FigureSolverError('render-failed', 'FreeCAD manifest 缺少 figureNumber')
  }
  const modelPaths = parsed['modelPaths'].map((entry) => {
    if (typeof entry !== 'string') {
      throw new FigureSolverError('render-failed', 'FreeCAD manifest 的 modelPaths 必须是字符串数组')
    }
    return entry
  })
  const modelWarnings = parseManifestModelWarnings(parsed['modelWarnings'])
  const views = parsed['views'].map((entry, index): FreeCadManifestView => {
    const where = `FreeCAD manifest views[${String(index)}]`
    if (!isRecord(entry)) throw new FigureSolverError('render-failed', `${where} 必须是对象`)
    const name = entry['name']
    const kind = entry['kind']
    const bbox = readBbox(entry['bbox'])
    if (typeof name !== 'string' || name === '') throw new FigureSolverError('render-failed', `${where} 缺少视图名`)
    if (kind !== 'view' && kind !== 'detail') throw new FigureSolverError('render-failed', `${where} 的 kind 不合法`)
    if (bbox === undefined) throw new FigureSolverError('render-failed', `${where} 的 bbox 不合法`)
    const rawAnchors = entry['anchors']
    if (!Array.isArray(rawAnchors)) throw new FigureSolverError('render-failed', `${where} 缺少 anchors`)
    const anchors = rawAnchors.map((anchor, anchorIndex): FreeCadManifestAnchor => {
      const anchorWhere = `${where}.anchors[${String(anchorIndex)}]`
      if (!isRecord(anchor)) throw new FigureSolverError('render-failed', `${anchorWhere} 必须是对象`)
      const numeral = anchor['numeral']
      const model = anchor['model']
      const point2d = readPair(anchor['point2d'])
      if (typeof numeral !== 'string' || numeral === '') {
        throw new FigureSolverError('render-failed', `${anchorWhere} 缺少 numeral`)
      }
      if (model !== null && (typeof model !== 'number' || !Number.isInteger(model) || model < 0)) {
        throw new FigureSolverError('render-failed', `${anchorWhere} 的 model 必须是非负整数或 null`)
      }
      if (point2d === undefined) throw new FigureSolverError('render-failed', `${anchorWhere} 的 point2d 不合法`)
      const callout = anchor['callout']
      if (callout !== undefined && (typeof callout !== 'number' || !Number.isInteger(callout) || callout < 0)) {
        throw new FigureSolverError('render-failed', `${anchorWhere} 的 callout 必须是非负整数`)
      }
      const rawVisibility = anchor['visibility']
      const visibility = rawVisibility === 'visible' || rawVisibility === 'occluded' || rawVisibility === 'not_assessed'
        ? rawVisibility
        : undefined
      const label = anchor['label']
      return {
        numeral,
        model,
        point2d,
        ...(typeof label === 'string' && label !== '' ? { label } : {}),
        ...(callout === undefined ? {} : { callout }),
        ...(visibility === undefined ? {} : { visibility }),
      }
    })
    const rawOwners = entry['pathOwners']
    let pathOwners: (number | null)[] | undefined
    if (rawOwners !== undefined) {
      if (!Array.isArray(rawOwners)) throw new FigureSolverError('render-failed', `${where} 的 pathOwners 必须是数组`)
      pathOwners = rawOwners.map((owner) => {
        if (owner === null) return null
        if (typeof owner !== 'number' || !Number.isInteger(owner) || owner < 0) {
          throw new FigureSolverError('render-failed', `${where} 的 pathOwners 条目非法：${JSON.stringify(owner)}`)
        }
        return owner
      })
    }
    const rawWarnings = entry['warnings']
    if (rawWarnings !== undefined && !Array.isArray(rawWarnings)) {
      throw new FigureSolverError('render-failed', `${where} 的 warnings 必须是数组`)
    }
    const warnings = rawWarnings === undefined
      ? undefined
      : rawWarnings.map((warning) => {
        if (typeof warning !== 'string') throw new FigureSolverError('render-failed', `${where} 的 warnings 必须是字符串数组`)
        return warning
      })
    const cylinders = parseManifestCylinders(entry['cylinders'], where)
    return {
      name,
      kind,
      bbox,
      anchors,
      ...(warnings === undefined ? {} : { warnings }),
      ...(pathOwners === undefined ? {} : { pathOwners }),
      ...(cylinders === undefined ? {} : { cylinders }),
      ...(typeof entry['base'] === 'string' ? { base: entry['base'] } : {}),
      ...(typeof entry['reference'] === 'string' ? { reference: entry['reference'] } : {}),
      ...(finite(entry['scale']) === undefined ? {} : { scale: finite(entry['scale']) as number }),
      ...(finite(entry['radiusMm']) === undefined ? {} : { radiusMm: finite(entry['radiusMm']) as number }),
    }
  })
  return {
    figureNumber,
    modelPaths,
    ...(modelWarnings === undefined ? {} : { modelWarnings }),
    views,
  }
}

/** 读取并校验 manifest 中可选的模型预检说明（旧 manifest 缺省返回 undefined）。 */
function parseManifestModelWarnings(raw: unknown): readonly string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new FigureSolverError('render-failed', 'FreeCAD manifest 的 modelWarnings 必须是数组')
  return raw.map((warning) => {
    if (typeof warning !== 'string') throw new FigureSolverError('render-failed', 'FreeCAD manifest 的 modelWarnings 必须是字符串数组')
    return warning
  })
}

/** 读取并校验 manifest 中可选的圆柱识别数据（旧 manifest 缺省返回 undefined）。 */
function parseManifestCylinders(raw: unknown, where: string): readonly AutoCenterlineCylinder[] | undefined {
  if (raw === undefined) return undefined
  const base = `${where}.cylinders`
  if (!Array.isArray(raw)) throw new FigureSolverError('render-failed', `${base} 必须是数组`)
  return raw.map((entry, index): AutoCenterlineCylinder => {
    const item = `${base}[${String(index)}]`
    if (!isRecord(entry)) throw new FigureSolverError('render-failed', `${item} 必须是对象`)
    const featureId = entry['featureId']
    const role = entry['role']
    const diameter = finite(entry['diameter'])
    if (typeof featureId !== 'string' || featureId === '') {
      throw new FigureSolverError('render-failed', `${item} 缺少 featureId`)
    }
    if (role !== 'through_hole' && role !== 'blind_hole' && role !== 'shaft') {
      throw new FigureSolverError('render-failed', `${item} 的 role 非法`)
    }
    if (diameter === undefined || diameter <= 0) {
      throw new FigureSolverError('render-failed', `${item} 的 diameter 非法`)
    }
    const readPoint = (value: unknown, label: string): readonly [number, number] | null => {
      if (value === null) return null
      const pair = readPair(value)
      if (pair === undefined) throw new FigureSolverError('render-failed', `${item} 的 ${label} 必须是 null 或两个有限数`)
      return pair
    }
    const center2d = readPoint(entry['center2d'], 'center2d')
    const axis2d = readPoint(entry['axis2d'], 'axis2d')
    const readLines = (
      value: unknown,
      label: string,
    ): readonly { readonly from: readonly [number, number]; readonly to: readonly [number, number] }[] => {
      if (!Array.isArray(value)) throw new FigureSolverError('render-failed', `${item} 的 ${label} 必须是数组`)
      return value.map((line, lineIndex) => {
        if (!isRecord(line)) throw new FigureSolverError('render-failed', `${item}.${label}[${String(lineIndex)}] 必须是对象`)
        const from = readPair(line['from'])
        const to = readPair(line['to'])
        if (from === undefined || to === undefined) {
          throw new FigureSolverError('render-failed', `${item}.${label}[${String(lineIndex)}] 的 from/to 必须是两个有限数`)
        }
        return { from, to }
      })
    }
    const visible = entry['visibleInView']
    if (visible !== undefined && typeof visible !== 'boolean') {
      throw new FigureSolverError('render-failed', `${item} 的 visibleInView 必须是布尔值`)
    }
    return {
      featureId,
      role,
      center2d,
      axis2d,
      diameter,
      centerlines: readLines(entry['centerlines'], 'centerlines'),
      retryCenterlines: readLines(entry['retryCenterlines'], 'retryCenterlines'),
      ...(visible === undefined ? {} : { visibleInView: visible }),
    }
  })
}

/** 计算视图在共享画布上的网格位置。 */
function layoutViews(views: readonly FreeCadManifestView[]): {
  readonly placements: readonly ViewPlacement[]
  readonly widthMm: number
  readonly heightMm: number
} {
  const count = views.length
  const columns = count <= 1 ? 1 : Math.ceil(Math.sqrt(count))
  const rows = Math.ceil(count / columns)
  const placements: ViewPlacement[] = []
  let y = 0
  let totalWidth = 0
  for (let row = 0; row < rows; row += 1) {
    let x = 0
    let rowHeight = 0
    for (let column = 0; column < columns; column += 1) {
      const index = row * columns + column
      const view = views[index]
      if (view === undefined) continue
      placements[index] = { x, y }
      x += view.bbox[2]
      rowHeight = Math.max(rowHeight, view.bbox[3])
    }
    totalWidth = Math.max(totalWidth, x)
    y += rowHeight
  }
  return { placements, widthMm: totalWidth, heightMm: y }
}

/** 解析标签属性。 */
function parseAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>()
  for (const match of source.matchAll(/([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attributes.set(match[1] as string, (match[2] ?? match[3]) as string)
  }
  return attributes
}

/** 解码 XML 文本与属性实体。 */
function decodeXml(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
}

/** 读取数值属性。 */
function numberAttr(attributes: ReadonlyMap<string, string>, name: string): number {
  const raw = attributes.get(name)
  const value = raw === undefined ? Number.NaN : Number(raw)
  if (!Number.isFinite(value)) {
    throw new FigureSolverError('render-failed', `FreeCAD SVG 属性 ${name} 缺失或不是有限数：${JSON.stringify(raw)}`)
  }
  return value
}

/** 解析可选文本对齐。 */
function textAnchorAttr(attributes: ReadonlyMap<string, string>): GeometryTextAnchor {
  const raw = attributes.get('text-anchor')
  if (raw === 'middle' || raw === 'end') return raw
  return 'start'
}

/** 解析分组 translate 变换。 */
function readTransform(
  attributes: ReadonlyMap<string, string>,
  parent: SvgContext,
): SvgContext {
  const transform = attributes.get('transform')
  const base: SvgContext = {
    dx: parent.dx,
    dy: parent.dy,
    ...(parent.strokeWidth === undefined ? {} : { strokeWidth: parent.strokeWidth }),
  }
  if (transform === undefined) return base
  const match = /^\s*translate\(\s*([-+\d.eE]+)(?:[\s,]+([-+\d.eE]+))?\s*\)\s*$/.exec(transform)
  if (match === null) {
    throw new FigureSolverError('render-failed', `FreeCAD SVG 含不支持的 transform：${transform}`)
  }
  const dx = Number(match[1])
  const dy = match[2] === undefined ? 0 : Number(match[2])
  return { ...base, dx: base.dx + dx, dy: base.dy + dy }
}

/** 解析点列表。 */
function parsePoints(raw: string, dx: number, dy: number): { xMm: number; yMm: number }[] {
  const numbers = [...raw.matchAll(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)].map(match => Number(match[0]))
  if (numbers.length < 4 || numbers.length % 2 !== 0) {
    throw new FigureSolverError('render-failed', 'FreeCAD SVG points 列表非法')
  }
  const points: { xMm: number; yMm: number }[] = []
  for (let index = 0; index < numbers.length; index += 2) {
    points.push({ xMm: (numbers[index] as number) + dx, yMm: (numbers[index + 1] as number) + dy })
  }
  return points
}

/**
 * 解析一个 FreeCAD 视图 SVG 成待定角色的几何图元。
 *
 * 只接受本仓 FreeCAD 产物包含的标签（g/path/line/circle/polygon/polyline/text）；
 * 坐标统一加上调用方给定的画布偏移与分组 translate。未知标签或非 translate 的
 * transform 立即失败，避免静默丢失几何。
 */
function parseViewSvg(
  svg: string,
  offsetX: number,
  offsetY: number,
): ParsedPrimitive[] {
  const primitives: ParsedPrimitive[] = []
  const stack: SvgContext[] = [{ dx: offsetX, dy: offsetY }]
  const tagPattern = /<[^>]+>/g
  const tokens: { readonly start: number; readonly end: number; readonly raw: string }[] = []
  for (const match of svg.matchAll(tagPattern)) {
    tokens.push({ start: match.index, end: match.index + match[0].length, raw: match[0] })
  }
  let tokenIndex = 0
  const current = (): SvgContext => stack[stack.length - 1] as SvgContext
  const readTextNode = (index: number, tagEnd: number): { text: string; nextIndex: number } => {
    const next = tokens[index + 1]
    const closeStart = next === undefined ? svg.length : next.start
    const rawText = svg.slice(tagEnd, closeStart)
    let nextIndex = index + 1
    if (next !== undefined && /^<\/\s*text\s*>$/i.test(next.raw)) nextIndex = index + 2
    return { text: decodeXml(rawText), nextIndex }
  }
  while (tokenIndex < tokens.length) {
    const token = tokens[tokenIndex] as { readonly start: number; readonly end: number; readonly raw: string }
    const raw = token.raw
    if (raw.startsWith('<?') || raw.startsWith('<!')) {
      tokenIndex += 1
      continue
    }
    const close = /^<\/\s*([A-Za-z][\w:-]*)\s*>$/.exec(raw)
    if (close !== null) {
      const name = close[1]?.toLowerCase()
      if (name === 'g') {
        if (stack.length <= 1) throw new FigureSolverError('render-failed', 'FreeCAD SVG 的 </g> 没有匹配的 <g>')
        stack.pop()
      }
      tokenIndex += 1
      continue
    }
    const open = /^<\s*([A-Za-z][\w:-]*)([\s\S]*?)\s*(\/?)>$/.exec(raw)
    if (open === null) {
      tokenIndex += 1
      continue
    }
    const tag = (open[1] as string).toLowerCase()
    const attributes = parseAttributes(open[2] as string)
    const selfClosing = open[3] === '/'
    if (tag === 'g') {
      if (!selfClosing) {
        const transformed = readTransform(attributes, current())
        const groupStroke = attributes.get('stroke-width')
        const width = groupStroke === undefined ? undefined : Number(groupStroke)
        stack.push(width !== undefined && Number.isFinite(width)
          ? { ...transformed, strokeWidth: width }
          : transformed)
      }
      tokenIndex += 1
      continue
    }
    if (tag === 'svg' || tag === 'title' || tag === 'desc') {
      tokenIndex += 1
      continue
    }
    const context = current()
    const ownStroke = attributes.get('stroke-width')
    const strokeWidth = ownStroke === undefined ? context.strokeWidth : Number(ownStroke)
    const roleAttr = attributes.get('data-dsh-role')
    const edgeKindRaw = attributes.get('data-dsh-edge-kind')
    let edgeKind: StructureEdgeKind | undefined
    if (edgeKindRaw !== undefined) {
      if (edgeKindRaw === 'outline' || edgeKindRaw === 'curve' || edgeKindRaw === 'seam') {
        edgeKind = edgeKindRaw
      } else {
        throw new FigureSolverError('render-failed', `FreeCAD SVG 含未知 data-dsh-edge-kind：${edgeKindRaw}`)
      }
    }
    const calloutRaw = attributes.get('data-dsh-callout')
    const detailRaw = attributes.get('data-dsh-detail')
    const callout = calloutRaw === undefined ? undefined : Number(calloutRaw)
    const detail = detailRaw === undefined ? undefined : Number(detailRaw)
    if (tag === 'text') {
      const { text, nextIndex } = readTextNode(tokenIndex, token.end)
      const x = numberAttr(attributes, 'x') + context.dx
      const y = numberAttr(attributes, 'y') + context.dy
      primitives.push({
        kind: 'text',
        ...(roleAttr === undefined ? {} : { roleAttr }),
        ...(callout === undefined ? {} : { callout }),
        ...(detail === undefined ? {} : { detail }),
        shape: { kind: 'text', origin: { xMm: x, yMm: y }, text },
        textAnchor: textAnchorAttr(attributes),
      })
      tokenIndex = nextIndex
      continue
    }
    const geometryAttributes = {
      ...(roleAttr === undefined ? {} : { roleAttr }),
      ...(edgeKind === undefined ? {} : { edgeKind }),
      ...(callout === undefined ? {} : { callout }),
      ...(detail === undefined ? {} : { detail }),
      ...(strokeWidth === undefined || !Number.isFinite(strokeWidth) ? {} : { strokeWidth }),
    }
    if (tag === 'path') {
      const d = attributes.get('d')
      if (d === undefined) throw new FigureSolverError('render-failed', 'FreeCAD SVG 的 <path> 缺少 d')
      const translated = translateSvgPathData(d, context.dx, context.dy)
      primitives.push({
        kind: 'path',
        ...geometryAttributes,
        shape: { kind: 'path', d: translated },
      })
    } else if (tag === 'line') {
      primitives.push({
        kind: 'line',
        ...geometryAttributes,
        shape: {
          kind: 'line',
          from: {
            xMm: numberAttr(attributes, 'x1') + context.dx,
            yMm: numberAttr(attributes, 'y1') + context.dy,
          },
          to: {
            xMm: numberAttr(attributes, 'x2') + context.dx,
            yMm: numberAttr(attributes, 'y2') + context.dy,
          },
        },
      })
    } else if (tag === 'circle') {
      primitives.push({
        kind: 'circle',
        ...geometryAttributes,
        shape: {
          kind: 'circle',
          center: {
            xMm: numberAttr(attributes, 'cx') + context.dx,
            yMm: numberAttr(attributes, 'cy') + context.dy,
          },
          radiusMm: numberAttr(attributes, 'r'),
        },
      })
    } else if (tag === 'polygon' || tag === 'polyline') {
      const rawPoints = attributes.get('points')
      if (rawPoints === undefined) throw new FigureSolverError('render-failed', `FreeCAD SVG 的 <${tag}> 缺少 points`)
      primitives.push({
        kind: 'polyline',
        ...geometryAttributes,
        shape: {
          kind: 'polyline',
          points: parsePoints(rawPoints, context.dx, context.dy),
          closed: tag === 'polygon',
        },
      })
    } else {
      throw new FigureSolverError('render-failed', `FreeCAD SVG 含不支持的标签：<${tag}>`)
    }
    tokenIndex += 1
  }
  if (stack.length !== 1) throw new FigureSolverError('render-failed', 'FreeCAD SVG 的 <g> 未闭合')
  return primitives
}

/** 汇总视图内可见线/隐藏线的最大描边宽度，用于区分两类路径。 */
function maxGeometryStroke(primitives: readonly ParsedPrimitive[]): number {
  let max = 0
  for (const primitive of primitives) {
    if (primitive.roleAttr !== undefined || primitive.kind === 'text') continue
    if (primitive.strokeWidth !== undefined && primitive.strokeWidth > max) max = primitive.strokeWidth
  }
  return max
}

/** 投影求解内部使用的标识引用。 */
type ProjectionRefs = {
  readonly figure: PdirFigure
  readonly document: PdirDocument
  readonly payload: ProjectionPayloadSemantics
  readonly componentIds: readonly ComponentId[]
  readonly calloutComponentIds: readonly ComponentId[]
  readonly componentByModel: ReadonlyMap<number, ComponentId | null>
}

/** 按模型下标取唯一部件；多个件号共用同一零件时返回 null，由视图级归属兜底。 */
function componentForModel(refs: ProjectionRefs, model: number | null): ComponentId | undefined {
  if (model === null) {
    return refs.payload.modelPaths.length === 1 ? refs.componentByModel.get(0) ?? undefined : undefined
  }
  const mapped = refs.componentByModel.get(model)
  return mapped ?? undefined
}

/** 构造图元归属；未知归属退到视图级 owner。 */
function elementOwner(viewId: ViewId, componentId: ComponentId | undefined): Geometry['owner'] {
  return componentId === undefined
    ? { kind: 'view', id: viewId }
    : { kind: 'component', id: componentId }
}

/**
 * 把 FreeCAD 结构/装配投影求解为 PDIR-G。
 *
 * 调用注入的投影端口，读取 manifest 与各视图 SVG，按 bbox 排成共享画布，并把
 * 路径/件号/中心线转成带 owner 的图元与逐视图锚点。任何渲染失败、manifest 或 SVG
 * 结构异常都转成分类清楚的 {@link FigureSolverError}，不返回部分几何。
 * @param input - 已审批的 PDIR-S、模型路径、输出目录、体例与 FreeCAD 端口。
 * @returns PDIR-G、警告与脚本 manifest。
 * @throws FigureSolverError 图型不匹配、输入索引非法、渲染失败、取消或产物不合法时。
 */
export async function solveFreeCadProjection(
  input: FreeCadProjectionSolveInput,
): Promise<FreeCadProjectionSolveResult> {
  const figure = input.figure
  const pdir = input.pdir
  if (isAborted(input.signal)) throw new FigureSolverError('aborted', 'FreeCAD 投影已取消')
  if (figure.typeId !== 'mechanical.structure' && figure.typeId !== 'mechanical.assembly') {
    throw new FigureSolverError('layout-invalid', `图 ${figure.id} 的图型 ${figure.typeId} 不是结构/装配投影`)
  }
  let edgePolicy: StructureEdgePolicy | undefined
  try {
    const normalized = input.edgePolicy === undefined ? undefined : normalizeStructureEdgePolicy(input.edgePolicy)
    edgePolicy = normalized?.dropEdgeKinds === undefined ? undefined : normalized
  } catch (error) {
    throw new FigureSolverError('layout-invalid', `结构线稿轮廓策略无效：${errorMessage(error)}`)
  }
  const payload = readProjectionPayload(figure)
  if (input.anchorCandidatesByCallout !== undefined
    && input.anchorCandidatesByCallout.length !== payload.callouts.length) {
    throw new FigureSolverError('layout-invalid', '逐 callout 候选数量与投影件号数量不一致')
  }
  if (payload.modelPaths.length !== input.resolvedModelPaths.length) {
    throw new FigureSolverError(
      'layout-invalid',
      `图 ${figure.id} 的模型数量不一致：载荷 ${String(payload.modelPaths.length)} 个，解析到 ${String(input.resolvedModelPaths.length)} 个`,
    )
  }
  const components = new Map<string, PdirSemantic['document']['components'][number]>(
    pdir.document.components.map(component => [String(component.id), component]),
  )
  const callouts = payload.callouts.map((callout, index) => {
    const component = components.get(String(callout.componentId))
    if (component === undefined) {
      throw new FigureSolverError('layout-invalid', `图 ${figure.id} 的件号 #${String(index + 1)} 引用了未登记部件 ${String(callout.componentId)}`)
    }
    const numeral = component.numeral?.trim() ?? ''
    if (numeral === '') {
      throw new FigureSolverError('layout-invalid', `图 ${figure.id} 的件号 #${String(index + 1)} 缺少组件标号`)
    }
    if (callout.model !== undefined && (callout.model < 0 || callout.model >= input.resolvedModelPaths.length)) {
      throw new FigureSolverError('layout-invalid', `图 ${figure.id} 的件号 #${String(index + 1)} 零件下标越界：${String(callout.model)}`)
    }
    const point3d = callout.point3d
    if (point3d !== undefined && (point3d.length !== 3 || point3d.some(value => !Number.isFinite(value)))) {
      throw new FigureSolverError('layout-invalid', `图 ${figure.id} 的件号 #${String(index + 1)} 的 3D 锚点必须是三个有限数`)
    }
    return {
      numeral,
      label: component.name,
      ...(point3d === undefined
        ? {}
        : { point3d: [point3d[0] as number, point3d[1] as number, point3d[2] as number] as const }),
      ...(callout.model === undefined ? {} : { model: callout.model }),
    }
  })
  const componentByModel = new Map<number, ComponentId | null>()
  for (const callout of payload.callouts) {
    const model = callout.model ?? (payload.modelPaths.length === 1 ? 0 : undefined)
    if (model === undefined) continue
    const existing = componentByModel.get(model)
    if (existing === undefined) componentByModel.set(model, callout.componentId)
    else if (existing !== callout.componentId) componentByModel.set(model, null)
  }
  const calloutComponentIds = payload.callouts.map(callout => callout.componentId)
  const refs: ProjectionRefs = {
    figure,
    document: pdir.document,
    payload,
    componentIds: calloutComponentIds,
    calloutComponentIds,
    componentByModel,
  }
  const effectiveViews = payload.views ?? DEFAULT_STRUCTURE_VIEWS
  const viewIdByName = new Map<string, ViewId>()
  for (const name of effectiveViews) {
    const view = figure.views.find(candidate => candidate.kind !== 'detail' && candidate.name === name)
    if (view === undefined) {
      throw new FigureSolverError('layout-invalid', `图 ${figure.id} 缺少投影视图 ${name} 的 PDIR 视图`)
    }
    viewIdByName.set(name, view.id)
  }
  const detailViews = figure.views.filter(view => view.kind === 'detail')
  const spec: StructureRenderSpec = {
    modelPaths: [...input.resolvedModelPaths],
    views: [...effectiveViews],
    scale: payload.scale ?? 1,
    showHidden: payload.showHidden ?? false,
    callouts,
    figureNumber: figure.number,
    outputDir: input.outputDir,
    strokeWidth: input.style.style.lineWidthsMm.outline,
    thinStrokeWidth: input.style.style.lineWidthsMm.thin,
    ...(payload.exploded === undefined ? {} : { exploded: payload.exploded }),
    autoCenterlines: payload.autoCenterlines === true,
    detectCylinders: true,
    details: payload.details.map(detail => ({
      base: detail.base,
      center: [detail.center[0] as number, detail.center[1] as number, detail.center[2] as number],
      radiusMm: detail.radiusMm,
      scale: detail.scale ?? 1,
      reference: detail.reference ?? '',
    })),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.anchorCandidatesByCallout === undefined
      ? {}
      : { anchorCandidatesByCallout: input.anchorCandidatesByCallout }),
    ...(edgePolicy === undefined ? {} : { edgePolicy }),
  }
  let outcome
  try {
    outcome = await input.render(spec)
  } catch (error) {
    if (isAborted(input.signal)) {
      throw new FigureSolverError('aborted', `FreeCAD 投影已取消：${errorMessage(error)}`)
    }
    throw new FigureSolverError(
      'render-failed',
      `FreeCAD 投影调用失败：${errorMessage(error)}`,
    )
  }
  if (!outcome.ok) {
    if (outcome.code === 'not_installed') throw new FigureSolverError('renderer-not-installed', outcome.error)
    if (outcome.code === 'aborted' || isAborted(input.signal)) throw new FigureSolverError('aborted', outcome.error)
    throw new FigureSolverError('render-failed', outcome.error)
  }
  if (isAborted(input.signal)) throw new FigureSolverError('aborted', 'FreeCAD 投影已取消')
  const manifestText = await readFile(outcome.manifestPath, 'utf8').catch((error: unknown) => {
    throw new FigureSolverError('render-failed', `FreeCAD manifest 不可读：${errorMessage(error)}`)
  })
  const manifest = parseManifest(manifestText)
  if (manifest.figureNumber !== figure.number) {
    throw new FigureSolverError('render-failed', `FreeCAD manifest 图号 ${String(manifest.figureNumber)} 与图 ${String(figure.number)} 不符`)
  }
  if (manifest.modelPaths.length !== input.resolvedModelPaths.length) {
    throw new FigureSolverError('render-failed', 'FreeCAD manifest 的模型数量与求解请求不符')
  }
  if (manifest.modelPaths.some((path, index) => path !== input.resolvedModelPaths[index])) {
    throw new FigureSolverError('render-failed', 'FreeCAD manifest 的模型路径列表与求解请求不一致')
  }
  const normalManifest = manifest.views.filter(view => view.kind === 'view')
  const detailManifest = manifest.views.filter(view => view.kind === 'detail')
  if (normalManifest.length !== effectiveViews.length) {
    throw new FigureSolverError('render-failed', `FreeCAD 返回 ${String(normalManifest.length)} 个普通视图，期望 ${String(effectiveViews.length)} 个`)
  }
  if (detailManifest.length !== detailViews.length) {
    throw new FigureSolverError('render-failed', `FreeCAD 返回 ${String(detailManifest.length)} 个放大视图，期望 ${String(detailViews.length)} 个`)
  }
  const seenViewNames = new Set<string>()
  for (const view of normalManifest) {
    if (!effectiveViews.includes(view.name as StructureViewName)) {
      throw new FigureSolverError('render-failed', `FreeCAD 返回了未请求的视图：${view.name}`)
    }
    if (seenViewNames.has(view.name)) {
      throw new FigureSolverError('render-failed', `FreeCAD 返回重复视图：${view.name}`)
    }
    seenViewNames.add(view.name)
  }
  for (const view of detailManifest) {
    if (view.base === undefined || !effectiveViews.includes(view.base as StructureViewName)) {
      throw new FigureSolverError('render-failed', `FreeCAD 放大视图 ${view.name} 的基视图 ${String(view.base)} 不在请求视图中`)
    }
  }
  const layout = layoutViews(manifest.views)
  const elements: Geometry[] = []
  const warnings: string[] = []
  const projectionSvgs: StructureProjectionSvg[] = []
  for (const warning of manifest.modelWarnings ?? []) {
    warnings.push(`图${String(figure.number)} 模型：${warning}`)
  }
  const anchors: GeometryAnchor[] = []
  let detailIndex = 0
  for (const [viewIndex, manifestView] of manifest.views.entries()) {
    const placement = layout.placements[viewIndex] as ViewPlacement
    let viewId: ViewId
    let svgPath: string
    if (manifestView.kind === 'view') {
      // 上面已按 effectiveViews 建立映射并校验 normalManifest 视图名均在其中。
      viewId = viewIdByName.get(manifestView.name) as ViewId
      svgPath = join(input.outputDir, structureSvgFilename(figure.number, manifestView.name as StructureViewName))
    } else {
      // detailManifest 数量已与 PDIR 放大视图数一致，逐项消费不会越界。
      const detailView = detailViews[detailIndex] as PdirFigure['views'][number]
      detailIndex += 1
      viewId = detailView.id
      const expectedBase = detailView.baseView === undefined
        ? undefined
        : figure.views.find(candidate => candidate.id === detailView.baseView)?.name
      if (expectedBase === undefined || expectedBase !== manifestView.base) {
        throw new FigureSolverError(
          'render-failed',
          `FreeCAD 放大视图 ${manifestView.name} 的基视图 ${String(manifestView.base)} 与 PDIR 基视图 ${String(expectedBase)} 不符`,
        )
      }
      svgPath = join(input.outputDir, structureDetailSvgFilename(figure.number, detailIndex))
    }
    for (const warning of manifestView.warnings ?? []) {
      warnings.push(`图${String(figure.number)} ${manifestView.name}：${warning}`)
    }
    const rawSvgText = await readFile(svgPath, 'utf8').catch((error: unknown) => {
      throw new FigureSolverError('render-failed', `FreeCAD 视图 SVG 不可读（${svgPath}）：${errorMessage(error)}`)
    })
    let svgText = rawSvgText
    let keptPathIndices: readonly number[] | undefined
    if (edgePolicy !== undefined) {
      let policyResult
      try {
        policyResult = applyStructureEdgePolicy(rawSvgText, edgePolicy)
      } catch (error) {
        throw new FigureSolverError('render-failed', `轮廓策略处理视图 ${manifestView.name} 失败：${errorMessage(error)}`)
      }
      svgText = policyResult.svg
      keptPathIndices = policyResult.keptPathIndices
      warnings.push(...policyResult.warnings.map(warning => `图${String(figure.number)} ${manifestView.name}：${warning}`))
      projectionSvgs.push({
        viewName: manifestView.name,
        originalText: rawSvgText,
        processedText: policyResult.svg,
        removed: policyResult.removed,
      })
    }
    const manualCenterlines: StructureCenterline[] = manifestView.kind !== 'view'
      ? []
      : payload.centerlines
        .filter(line => line.view === manifestView.name)
        .map(line => ({
          from: [line.from[0], line.from[1]] as [number, number],
          to: [line.to[0], line.to[1]] as [number, number],
        }))
    const cylinders = manifestView.cylinders ?? []
    let acceptedAutoLines: StructureCenterline[] = []
    if (manifestView.kind === 'view'
      && payload.exploded !== true
      && cylinders.length > 0) {
      const autoCenterlines = resolveAutoViewCenterlines({
        svg: svgText,
        figureNumber: figure.number,
        viewName: manifestView.name,
        viewKind: manifestView.kind,
        exploded: false,
        cylinders,
        manualCenterlines,
        autoCenterlines: payload.autoCenterlines === true,
      })
      warnings.push(...autoCenterlines.warnings)
      acceptedAutoLines = autoCenterlines.accepted
    }
    const offsetX = -manifestView.bbox[0] + placement.x
    const offsetY = -manifestView.bbox[1] + placement.y
    const primitives = parseViewSvg(svgText, offsetX, offsetY)
    const rawPathOwners = manifestView.pathOwners
    const pathOwners = rawPathOwners === undefined || keptPathIndices === undefined
      ? rawPathOwners
      : keptPathIndices.map(index => rawPathOwners[index] ?? null)
    const pathCount = primitives.filter(primitive => primitive.kind === 'path').length
    if (pathOwners !== undefined && pathOwners.length !== pathCount) {
      throw new FigureSolverError(
        'render-failed',
        `FreeCAD 视图 ${manifestView.name} 的 pathOwners 数量 ${String(pathOwners.length)} 与路径数 ${String(pathCount)} 不符`,
      )
    }
    const maxStroke = maxGeometryStroke(primitives)
    let pathIndex = 0
    const hiddenStyle: GeometryLineStyle = payload.hiddenLineStyle === 'dashed' ? 'dashed' : 'solid'
    for (const primitive of primitives) {
      if (primitive.kind === 'path') pathIndex += 1
      const element = toGeometryElement({
        primitive,
        refs,
        viewId,
        manifestView,
        pathOwnerIndex: primitive.kind === 'path' ? (pathOwners?.[pathIndex - 1] ?? null) : null,
        maxStroke,
        hiddenStyle,
        elementId: `geom:${String(figure.id)}:${String(elements.length)}`,
      })
      elements.push(element)
    }
    const centerlineElement = (line: { readonly from: readonly [number, number]; readonly to: readonly [number, number] }): Geometry => ({
      id: `geom:${String(figure.id)}:${String(elements.length)}`,
      owner: { kind: 'view', id: viewId },
      viewId,
      role: 'centerline',
      shape: {
        kind: 'line',
        from: {
          xMm: line.from[0] + offsetX,
          yMm: line.from[1] + offsetY,
        },
        to: {
          xMm: line.to[0] + offsetX,
          yMm: line.to[1] + offsetY,
        },
      },
      appearance: { stylePointer: '/lineWidthsMm/thin' },
      fill: 'none',
      lineStyle: 'dash-dot',
      visibility: 'visible',
    })
    for (const line of payload.centerlines) {
      if (line.view !== manifestView.name || manifestView.kind !== 'view') continue
      elements.push(centerlineElement(line))
    }
    for (const line of acceptedAutoLines) elements.push(centerlineElement(line))
    if (manifestView.anchors.length > 0) {
      const facts = manifestView.anchors.map((anchor) => {
        const calloutIndex = anchor.callout
        if (calloutIndex !== undefined && payload.callouts[calloutIndex] === undefined) {
          throw new FigureSolverError('layout-invalid', `FreeCAD 视图 ${manifestView.name} 的锚点 ${anchor.numeral} 引用了不存在的件号 #${String(calloutIndex + 1)}`)
        }
        const modelIndex = calloutIndex ?? anchor.model ?? (payload.modelPaths.length === 1 ? 0 : null)
        const callout = calloutIndex === undefined ? undefined : payload.callouts[calloutIndex]
        const source: 'auto' | 'explicit' = callout?.point3d === undefined ? 'auto' : 'explicit'
        return {
          numeral: anchor.numeral,
          model: modelIndex,
          point2d: [
            anchor.point2d[0] - manifestView.bbox[0] + placement.x,
            anchor.point2d[1] - manifestView.bbox[1] + placement.y,
          ] as const,
          ...(anchor.visibility === undefined ? {} : { visibility: anchor.visibility }),
          source,
        }
      })
      const refsForAnchors = {
        viewIds: { [manifestView.name]: viewId },
        componentIds: refs.componentIds,
      }
      anchors.push(...freeCadViewAnchors([{ name: manifestView.name, anchors: facts }], refsForAnchors))
    }
  }
  const geometry: PdirGeometry = {
    version: 2,
    figureId: figure.id,
    widthMm: layout.widthMm,
    heightMm: layout.heightMm,
    elements,
    anchors,
  }
  assertFigureLayout(figure, geometry, { requirePresentation: true })
  if (input.anchorCandidatesByCallout !== undefined) {
    assertRequiredAnchorCoverage(geometry, payload.callouts.map(callout => callout.componentId))
  }
  return {
    geometry,
    warnings,
    manifest,
    ...(projectionSvgs.length === 0 ? {} : { projectionSvgs }),
  }
}

/** 来源绑定路径的必需部件覆盖：每个部件至少在一个指定视图取得可见锚点。 */
function assertRequiredAnchorCoverage(
  geometry: PdirGeometry,
  componentIds: readonly ComponentId[],
): void {
  for (const componentId of new Set(componentIds)) {
    if (!geometry.anchors.some(anchor => anchor.componentId === componentId && anchor.visibility === 'visible')) {
      throw new FigureSolverError(
        'layout-invalid',
        `必需部件 ${componentId} 在所有指定视图均无可见锚点（遮挡或未评估），来源绑定正式构建阻断`,
      )
    }
  }
}

/** 单个 SVG 图元到 PDIR-G 图元的转换参数。 */
type ToGeometryInput = {
  readonly primitive: ParsedPrimitive
  readonly refs: ProjectionRefs
  readonly viewId: ViewId
  readonly manifestView: FreeCadManifestView
  readonly pathOwnerIndex: number | null
  readonly maxStroke: number
  readonly hiddenStyle: GeometryLineStyle
  readonly elementId: string
}

/** 把解析出的 SVG 图元转换为带归属的 PDIR-G 图元。 */
function toGeometryElement(input: ToGeometryInput): Geometry {
  const { primitive, refs, viewId, elementId } = input
  const roleAttr = primitive.roleAttr
  if (roleAttr === 'leader' || roleAttr === 'terminal' || roleAttr === 'numeral') {
    const calloutIndex = primitive.callout
    const componentId = calloutIndex === undefined ? undefined : refs.calloutComponentIds[calloutIndex]
    if (calloutIndex !== undefined && componentId === undefined) {
      throw new FigureSolverError('render-failed', `FreeCAD SVG 的件号属性引用了不存在的件号 #${String(calloutIndex + 1)}`)
    }
    const owner = elementOwner(viewId, componentId)
    if (roleAttr === 'leader') {
      return {
        id: elementId,
        owner,
        viewId,
        role: 'leader',
        shape: primitive.shape,
        appearance: { stylePointer: '/lineWidthsMm/thin' },
        fill: 'none',
        lineStyle: 'solid',
        visibility: 'visible',
      }
    }
    if (roleAttr === 'terminal') {
      return {
        id: elementId,
        owner,
        viewId,
        role: 'symbol',
        shape: primitive.shape,
        appearance: { stylePointer: '/lineWidthsMm/outline' },
        fill: 'solid',
        lineStyle: 'none',
        visibility: 'visible',
      }
    }
    return {
      id: elementId,
      owner,
      viewId,
      role: 'numeral',
      shape: primitive.shape,
      appearance: { stylePointer: '/fonts/numeralMm' },
      fill: 'solid',
      lineStyle: 'none',
      textAnchor: primitive.textAnchor as GeometryTextAnchor,
      textDirection: 'horizontal',
      visibility: 'visible',
    }
  }
  if (primitive.kind === 'text') {
    // 窗口标号（基视图或放大视图）属于所在视图，不参与件号归属。
    return {
      id: elementId,
      owner: { kind: 'view', id: viewId },
      viewId,
      role: roleAttr === 'detail-label' ? 'view-name' : 'caption',
      shape: primitive.shape,
      appearance: { stylePointer: '/fonts/viewNameMm' },
      fill: 'solid',
      lineStyle: 'none',
      textAnchor: primitive.textAnchor as GeometryTextAnchor,
      textDirection: 'horizontal',
      visibility: 'visible',
    }
  }
  if (roleAttr === 'detail-marker') {
    return {
      id: elementId,
      owner: { kind: 'view', id: viewId },
      viewId,
      role: 'decoration',
      shape: primitive.shape,
      appearance: { stylePointer: '/lineWidthsMm/outline' },
      fill: 'none',
      lineStyle: 'solid',
      visibility: 'visible',
    }
  }
  if (roleAttr !== undefined) {
    throw new FigureSolverError('render-failed', `FreeCAD SVG 含未知 data-dsh-role：${roleAttr}`)
  }
  const componentId = input.manifestView.kind === 'detail'
    ? undefined
    : componentForModel(refs, input.pathOwnerIndex)
  const hidden = input.maxStroke > 0
    && primitive.strokeWidth !== undefined
    && primitive.strokeWidth < input.maxStroke - 1e-9
  let explicitRole: 'edge' | 'outline' | undefined
  if (primitive.edgeKind !== undefined) {
    explicitRole = primitive.edgeKind === 'seam' ? 'edge' : 'outline'
  }
  return {
    id: elementId,
    owner: elementOwner(viewId, componentId),
    viewId,
    role: hidden ? 'edge' : explicitRole ?? 'outline',
    shape: primitive.shape,
    appearance: { stylePointer: hidden ? '/lineWidthsMm/thin' : '/lineWidthsMm/outline' },
    fill: 'none',
    lineStyle: hidden ? input.hiddenStyle : 'solid',
    visibility: 'visible',
  }
}
