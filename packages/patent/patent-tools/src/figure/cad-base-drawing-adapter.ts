/**
 * 客户 DWG/DXF 底图适配器（OpenCADStudio）的默认出图配置与 `plot` 请求构造（纯函数，无 IO）。
 *
 * 默认值来自 2026-12-31 对 OpenCADStudio 2026.53 的实测（G1–G6 + 边距/字体补测）：
 * - `area: "window"` 且窗口按绘图范围每边外扩 5%：`fit: true` 直接按 extents 铺满纸张会把
 *   贴边文字裁掉（实测某样本右侧标号越页约 2pt）；`offset_x/offset_y` 在 `center: true` 时
 *   不生效，`lineweights: false` 会把全部线条压成 0.035mm 发丝线，均不可作为留白手段。
 * - `plot_style: "monochrome.ctb"`：默认出图保留源图颜色，该样式把 s10/s6 的彩色像素降到 0。
 * - `text_as_outlines: true`（仅 SVG）：默认 SVG 文本带请求字体名，渲染依赖主机字体，且本机
 *   Inkscape 1.4.4 导出含 `<text>` 的 SVG 为损坏 PDF；转曲后无字体依赖且导出 PDF 有效。
 *
 * 出图后的验收（宿主侧执行）：SVG 检查无 `<text>`、无 `<image>`、颜色仅黑/白、墨迹不越出画布
 * 且四边留白大于容差；PDF 只检查 `%PDF-` 文件头，文字越页与中文完整性由宿主按需用
 * `pdftotext` 复核（本模块不解析 PDF）。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-base-drawing-adapter
 */

import { PatentToolError } from '../error.ts'
import { RENDER_CURVE_TOLERANCE_MM, polyBounds } from './render-check-findings.ts'
import { scanSvg } from './render-check-scan.ts'
import { assertSafeSvg } from './svg-annotate.ts'
import { resolveSvgViewport } from './svg-viewport.ts'

/** 绘图范围，按 OpenCADStudio `window` 的顺序：`[xMin, yMin, xMax, yMax]`（绘图单位）。 */
export type PlotBounds = readonly [xMin: number, yMin: number, xMax: number, yMax: number]

/** 底图出图的部署配置；每个字段均可由调用方覆盖。 */
export type CadBaseDrawingPlotConfig = {
  /** 布局名；默认 `Model`。 */
  readonly layout: string
  /** 纸张目录名；默认 A4 横向。 */
  readonly paper: string
  /** 是否按绘图范围自适应缩放；默认 `true`（配合外扩窗口产生页边距）。 */
  readonly fit: boolean
  /** 是否居中；默认 `true`（`offset_x/offset_y` 仅在 `center: false` 时生效）。 */
  readonly center: boolean
  /** 打印样式表名；默认 `monochrome.ctb`（黑线白底）。 */
  readonly plotStyle: string
  /** SVG 输出是否把文字转为字形轮廓；默认 `true`，PDF 输出忽略该值。 */
  readonly textAsOutlines: boolean
  /** 绘图范围每边外扩比例（大于 0 且不大于 1），作为页边距来源；默认 `0.05`（实测 A4 下约 9–13mm 留白）。 */
  readonly windowPaddingRatio: number
  /**
   * 纸张方向；缺省不传给 `plot`，由 OpenCADStudio 按图形范围自动选择（横宽图会得到
   * 297×210 横向页）。专利附图要求竖向绘制，草稿绘制出图显式传 `portrait`。
   */
  readonly orientation?: 'portrait' | 'landscape'
}

/** 实测确认的 DWG/DXF 底图出图默认配置（OpenCADStudio 2026.53）。 */
export const DEFAULT_CAD_BASE_DRAWING_PLOT_CONFIG: Readonly<CadBaseDrawingPlotConfig> = Object.freeze({
  layout: 'Model',
  paper: 'ISO_A4_(210.00_x_297.00_MM)',
  fit: true,
  center: true,
  plotStyle: 'monochrome.ctb',
  textAsOutlines: true,
  windowPaddingRatio: 0.05,
})

/** `--serve` 协议的 `plot` 请求（一行一个 JSON 对象）。 */
export type OpenCadStudioPlotRequest = {
  /** 共享控制协议版本。 */
  readonly protocol: 1
  /** 操作名。 */
  readonly op: 'plot'
  /** 调用方生成的请求标识。 */
  readonly request_id: string
  /** 已打开文档的编号。 */
  readonly document_id: number
  /** 输出路径（`.svg` 或 `.pdf`）。 */
  readonly path: string
  /** 布局名。 */
  readonly layout: string
  /** 绘图区域模式；本适配器固定用 `window` 以携带留白。 */
  readonly area: 'window'
  /** 外扩后的绘图窗口 `[xMin, yMin, xMax, yMax]`。 */
  readonly window: PlotBounds
  /** 纸张目录名。 */
  readonly paper: string
  /** 是否自适应缩放。 */
  readonly fit: boolean
  /** 是否居中。 */
  readonly center: boolean
  /** 打印样式表名。 */
  readonly plot_style: string
  /** 仅 SVG 输出携带：是否把文字转为字形轮廓。 */
  readonly text_as_outlines?: boolean
  /** 仅 SVG 输出携带：是否给绘制项加 `data-layer` 图层分组属性。 */
  readonly layer_attributes?: boolean
  /** 纸张方向；缺省由 OpenCADStudio 自动选择。 */
  readonly orientation?: 'portrait' | 'landscape'
}

/** 构造 `plot` 请求的输入。 */
export type CadBaseDrawingPlotRequestInput = {
  /** 已打开文档的编号（`state` 响应中的 `document_id`）。 */
  readonly documentId: number
  /** 调用方生成的请求标识。 */
  readonly requestId: string
  /** 输出路径；扩展名 `.svg` 或 `.pdf` 决定文字转曲字段是否携带。 */
  readonly outputPath: string
  /** 绘图范围（未外扩），通常取自实体范围或 DXF 包围盒。 */
  readonly bounds: PlotBounds
  /** 覆盖默认配置的字段。 */
  readonly config?: Partial<CadBaseDrawingPlotConfig>
}

function invalid(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: 'cad_base_drawing_adapter' })
}

function finite(value: number): boolean {
  return Number.isFinite(value)
}

/**
 * 解析并校验底图出图配置：未给出的字段取默认值，非法值抛出 `invalid_tool_input`。
 * @param overrides - 需要覆盖的配置字段；省略时返回默认配置。
 * @returns 完整的配置（不会被调用方后续修改影响）。
 */
export function resolveCadBaseDrawingPlotConfig(
  overrides: Partial<CadBaseDrawingPlotConfig> = {},
): CadBaseDrawingPlotConfig {
  const resolved: CadBaseDrawingPlotConfig = { ...DEFAULT_CAD_BASE_DRAWING_PLOT_CONFIG, ...overrides }
  if (resolved.layout.trim() === '') throw invalid('底图出图配置 layout 不能为空')
  if (resolved.paper.trim() === '') throw invalid('底图出图配置 paper 不能为空')
  if (resolved.plotStyle.trim() === '') throw invalid('底图出图配置 plotStyle 不能为空')
  if (!finite(resolved.windowPaddingRatio) || resolved.windowPaddingRatio <= 0 || resolved.windowPaddingRatio > 1) {
    throw invalid('底图出图配置 windowPaddingRatio 必须大于 0 且不大于 1')
  }
  const configuredOrientation: string | undefined = resolved.orientation
  if (configuredOrientation !== undefined && configuredOrientation !== 'portrait' && configuredOrientation !== 'landscape') {
    throw invalid('底图出图配置 orientation 只接受 portrait 或 landscape')
  }
  return resolved
}

/**
 * 按比例外扩绘图范围，生成带留白的 `window`。
 *
 * 外扩量按各轴跨度乘 `paddingRatio` 计算；配合 `fit: true` 时，留白会随之缩放进纸张，
 * 从而避免图形/文字贴纸边被裁。
 * @param bounds - 原始绘图范围 `[xMin, yMin, xMax, yMax]`。
 * @param paddingRatio - 每边外扩比例（必须大于 0 且不大于 1）。
 * @returns 外扩后的窗口 `[xMin, yMin, xMax, yMax]`。
 */
export function paddedPlotWindow(bounds: PlotBounds, paddingRatio: number): PlotBounds {
  const [xMin, yMin, xMax, yMax] = bounds
  if (![xMin, yMin, xMax, yMax].every(finite)) throw invalid('绘图范围必须全部为有限数值')
  if (xMax <= xMin || yMax <= yMin) throw invalid('绘图范围必须满足 xMax > xMin 且 yMax > yMin')
  if (!finite(paddingRatio) || paddingRatio <= 0 || paddingRatio > 1) {
    throw invalid('windowPaddingRatio 必须大于 0 且不大于 1')
  }
  const padX = (xMax - xMin) * paddingRatio
  const padY = (yMax - yMin) * paddingRatio
  const window: PlotBounds = [xMin - padX, yMin - padY, xMax + padX, yMax + padY]
  if (!window.every(finite)) throw invalid('外扩后的绘图范围超出有限数值范围')
  return window
}

/**
 * 构造 OpenCADStudio `--serve` 的 `plot` 请求对象。
 *
 * 请求固定使用 `area: "window"`：先用 `paddedPlotWindow` 把 `bounds` 每边外扩
 * `windowPaddingRatio`，再连同 `fit`/`center`/`plot_style` 交给 `plot`。输出为 `.svg` 时
 * 携带 `text_as_outlines`；`.pdf` 不携带该字段（PDF 忽略 SVG 专属选项）。
 * @param input - 文档编号、请求标识、输出路径、绘图范围与可选配置覆盖。
 * @returns 可直接序列化为一行 JSON 发给 `--serve` 的 `plot` 请求。
 */
export function buildCadBaseDrawingPlotRequest(input: CadBaseDrawingPlotRequestInput): OpenCadStudioPlotRequest {
  const config = resolveCadBaseDrawingPlotConfig(input.config)
  if (!Number.isInteger(input.documentId) || input.documentId < 1) {
    throw invalid('documentId 必须为正整数')
  }
  if (input.requestId.trim() === '') throw invalid('requestId 不能为空')
  const extension = (/\.([^./\\]+)$/.exec(input.outputPath)?.[1] ?? '').toLowerCase()
  if (extension !== 'svg' && extension !== 'pdf') {
    throw invalid('输出路径必须以 .svg 或 .pdf 结尾')
  }
  const window = paddedPlotWindow(input.bounds, config.windowPaddingRatio)
  const base = {
    protocol: 1 as const,
    op: 'plot' as const,
    request_id: input.requestId,
    document_id: input.documentId,
    path: input.outputPath,
    layout: config.layout,
    area: 'window' as const,
    window,
    paper: config.paper,
    fit: config.fit,
    center: config.center,
    plot_style: config.plotStyle,
    ...(config.orientation === undefined ? {} : { orientation: config.orientation }),
  }
  return extension === 'svg' ? { ...base, text_as_outlines: config.textAsOutlines } : base
}

/** 出图后置校验项名称。 */
export type CadBaseDrawingPlotCheckName =
  | 'svg-text-outlined'
  | 'svg-vector-only'
  | 'svg-monochrome'
  | 'svg-inside-page'
  | 'svg-margins'
  | 'pdf-signature'

/** 一项出图后置校验的结果。 */
export type CadBaseDrawingPlotCheck = {
  /** 校验项名称。 */
  readonly name: CadBaseDrawingPlotCheckName
  /** 是否通过。 */
  readonly ok: boolean
  /** 面向使用者的量测或失败说明。 */
  readonly detail: string
}

/** 出图后置校验结果：逐项检查与总判定。 */
export type CadBaseDrawingPlotOutputInspection = {
  /** 全部检查通过时为 true。 */
  readonly ok: boolean
  /** 逐项检查结果。 */
  readonly checks: readonly CadBaseDrawingPlotCheck[]
}

/** 后置校验允许读取的 SVG 上限（字节）；防止对异常巨大的产物做全量解析。 */
export const MAX_PLOT_SVG_BYTES = 64 * 1024 * 1024

/** 留白与越界的量测容差（毫米）。 */
const PAGE_MARGIN_TOLERANCE_MM = 0.05

/** 允许出现的描边/填充颜色：黑、白、无色及继承色；先按小写去空白归一化后比较。 */
const ALLOWED_PAINTS: ReadonlySet<string> = new Set([
  'none',
  'transparent',
  'currentcolor',
  '#000',
  '#000000',
  'black',
  '#fff',
  '#ffffff',
  'white',
  'rgb(0,0,0)',
  'rgb(255,255,255)',
  'rgba(0,0,0,1)',
  'rgba(255,255,255,1)',
])

/** PDF 文件头 `%PDF-` 的字节。 */
const PDF_SIGNATURE: readonly number[] = [0x25, 0x50, 0x44, 0x46, 0x2d]

function countElements(source: string, names: string): number {
  const matches = source.match(new RegExp(`<(?:[\\w.-]+:)?(?:${names})[\\s/>]`, 'gi'))
  return matches === null ? 0 : matches.length
}

function normalizePaint(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '')
}

/**
 * 收集非黑白的绘制颜色：检查 `fill`/`stroke` 属性、`style` 属性里的声明与 `<style>` 块中的规则。
 * 属性名须在空白之后（避免把 `data-fill`、带命名空间前缀的属性当成绘制颜色）。
 */
function disallowedPaints(source: string): readonly string[] {
  const disallowed = new Set<string>()
  const record = (raw: string): void => {
    const paint = normalizePaint(raw)
    if (!ALLOWED_PAINTS.has(paint)) disallowed.add(paint)
  }
  const attribute = /(?<=\s)(?:fill|stroke)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
  for (const match of source.matchAll(attribute)) {
    record(String(match[1] ?? match[2]))
  }
  const styleAttribute = /(?<=\s)style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
  for (const match of source.matchAll(styleAttribute)) {
    const style = String(match[1] ?? match[2])
    for (const declaration of style.split(';')) {
      const property = /^\s*(?:fill|stroke)\s*:\s*(.+?)\s*$/i.exec(declaration)
      if (property?.[1] !== undefined) record(property[1].replace(/\s*!important\s*$/i, ''))
    }
  }
  const styleBlock = /<style\b[^>]*>([\s\S]*?)<\/style>/gi
  for (const block of source.matchAll(styleBlock)) {
    const css = String(block[1])
    const declaration = /(?:^|[;{])\s*(?:fill|stroke)\s*:\s*([^;}]+)/gi
    for (const match of css.matchAll(declaration)) {
      record(String(match[1]))
    }
  }
  return [...disallowed].sort()
}

type PlotInkBounds = { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }

type InkBoundsResult = { readonly bounds?: PlotInkBounds; readonly error?: string }

function inkBoundsOf(svg: string): InkBoundsResult {
  try {
    assertSafeSvg(svg, MAX_PLOT_SVG_BYTES)
  } catch (error) {
    return { error: error instanceof Error ? error.message : /* v8 ignore next -- assertSafeSvg 只抛 SvgAnnotateError */ String(error) }
  }
  const scan = scanSvg(svg, { curveToleranceMm: RENDER_CURVE_TOLERANCE_MM })
  if (scan.unmeasured.length > 0) {
    return { error: `含未量测的 SVG 内容：${scan.unmeasured.slice(0, 3).join('；')}` }
  }
  // 白填充且不描边的图元是背景遮挡（OpenCADStudio 在 SVG 首部铺一张整页白底），
  // 不算墨迹；其余描边或非遮挡填充都参与落版范围量测。描边以中心线量测，再向四周
  // 外扩最大描边半宽，避免粗线把墨迹推出画布或压掉留白却被判通过。
  const visible = scan.shapes.filter(shape => shape.stroked || !shape.occludes)
  const points = visible.flatMap(shape => shape.subpaths.flatMap(subpath => subpath.points))
  if (points.length === 0) return {}
  const bounds = polyBounds(points)
  const halfStroke = scan.shapes.reduce((max, shape) => shape.stroked ? Math.max(max, shape.strokeWidthMm / 2) : max, 0)
  return {
    bounds: {
      minX: bounds.minX - halfStroke,
      minY: bounds.minY - halfStroke,
      maxX: bounds.maxX + halfStroke,
      maxY: bounds.maxY + halfStroke,
    },
  }
}

function toNumber(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 校验 OpenCADStudio 产出的 SVG 是否符合专利底图交付口径：无 `<text>`（文字已转曲）、
 * 无 `<image>` 栅格、颜色仅黑/白、墨迹不越出画布且四边留白大于容差。
 * @param svg - SVG 文本。
 * @returns 逐项检查结果与总判定；解析失败时对应项为不通过而不是抛出。
 */
export function inspectCadBaseDrawingPlotSvg(svg: string): CadBaseDrawingPlotOutputInspection {
  const body = svg.replace(/<!--[\s\S]*?-->/g, '')
  const textCount = countElements(body, 'text|textPath')
  const imageCount = countElements(body, 'image')
  const paints = disallowedPaints(body)
  const checks: CadBaseDrawingPlotCheck[] = [
    {
      name: 'svg-text-outlined',
      ok: textCount === 0,
      detail: textCount === 0 ? '无 <text> 元素，文字已转曲' : `仍有 ${textCount} 个 <text> 元素，文字未转曲`,
    },
    {
      name: 'svg-vector-only',
      ok: imageCount === 0,
      detail: imageCount === 0 ? '无 <image> 栅格元素' : `含 ${imageCount} 个 <image> 栅格元素`,
    },
    {
      name: 'svg-monochrome',
      ok: paints.length === 0,
      detail: paints.length === 0 ? '颜色仅黑/白/无色' : `含非黑白颜色：${paints.join(', ')}`,
    },
  ]
  const openTag = /<svg\b[^>]*>/i.exec(body)?.[0]
  const viewport = openTag === undefined ? undefined : resolveSvgViewport(openTag)
  const widthMm = viewport?.widthMm
  const heightMm = viewport?.heightMm
  if (widthMm === undefined || heightMm === undefined) {
    const detail = '根 <svg> 缺少可解析的 width/height（毫米），无法量测页面与留白'
    checks.push({ name: 'svg-inside-page', ok: false, detail })
    checks.push({ name: 'svg-margins', ok: false, detail })
    return { ok: false, checks }
  }
  const ink = inkBoundsOf(svg)
  if (ink.error !== undefined) {
    const detail = `SVG 安全校验或量测失败：${ink.error}`
    checks.push({ name: 'svg-inside-page', ok: false, detail })
    checks.push({ name: 'svg-margins', ok: false, detail })
    return { ok: false, checks }
  }
  if (ink.bounds === undefined) {
    const detail = '未量测到任何可见绘制内容'
    checks.push({ name: 'svg-inside-page', ok: false, detail })
    checks.push({ name: 'svg-margins', ok: false, detail })
    return { ok: false, checks }
  }
  const { minX, minY, maxX, maxY } = ink.bounds
  const inside = minX >= -PAGE_MARGIN_TOLERANCE_MM && minY >= -PAGE_MARGIN_TOLERANCE_MM
    && maxX <= widthMm + PAGE_MARGIN_TOLERANCE_MM && maxY <= heightMm + PAGE_MARGIN_TOLERANCE_MM
  const margins = { left: minX, top: minY, right: widthMm - maxX, bottom: heightMm - maxY }
  const hasMargins = margins.left > PAGE_MARGIN_TOLERANCE_MM && margins.top > PAGE_MARGIN_TOLERANCE_MM
    && margins.right > PAGE_MARGIN_TOLERANCE_MM && margins.bottom > PAGE_MARGIN_TOLERANCE_MM
  const f = (value: number): number => toNumber(value)
  checks.push({
    name: 'svg-inside-page',
    ok: inside,
    detail: `墨迹范围 (${f(minX)}, ${f(minY)})-(${f(maxX)}, ${f(maxY)})，画布 ${f(widthMm)}×${f(heightMm)} mm`,
  })
  checks.push({
    name: 'svg-margins',
    ok: hasMargins,
    detail: `四边留白 左 ${f(margins.left)} / 上 ${f(margins.top)} / 右 ${f(margins.right)} / 下 ${f(margins.bottom)} mm`,
  })
  return { ok: checks.every(check => check.ok), checks }
}

/**
 * 校验 OpenCADStudio 产出的 PDF 的基本结构：非空且以 `%PDF-` 文件头开始。
 *
 * 布局越页与中文完整性属于宿主侧可选用 `pdftotext` 复核的项，本函数不做解析。
 * @param bytes - PDF 文件字节。
 * @returns 单项检查结果与总判定。
 */
export function inspectCadBaseDrawingPlotPdf(bytes: Uint8Array): CadBaseDrawingPlotOutputInspection {
  const ok = bytes.length > PDF_SIGNATURE.length && PDF_SIGNATURE.every((byte, index) => bytes[index] === byte)
  return {
    ok,
    checks: [{
      name: 'pdf-signature',
      ok,
      detail: ok ? `PDF 文件头有效（${bytes.length} 字节）` : '不是有效 PDF（缺少 %PDF- 文件头或文件为空）',
    }],
  }
}
