/**
 * 成文图号证据检查：核对图面可见图号、metadata 转路径线索、来源声明与期望图号是否一致。
 *
 * 可见图号只认带 `data-dsh-role="caption"` 的 `<text>` 中完整、未隐藏、未被裁切且与期望图号
 * 一致的文本。`<metadata data-dsh-caption>` 只辅助文字转路径后的追踪：纯 metadata 没有图形
 * 证据时拒绝，只有图形证据并同时获得绑定与最终图面复核时才按转路径图放行。`captionInImage`
 * 与位图一样只表达来源声明，自身不能证明图号。`data-dsh-caption` 的旧注释与
 * `defs`/`symbol`/`clipPath`/`mask` 等不参与渲染的内容仍不计证据。
 *
 * `patent-filing` 不依赖 `patent-tools`，这里保留门禁所需的最小 SVG 解析，不复用渲染复核的扫描器。
 * @module @deepseek-ai/dsh-patent-filing/filing/svg-caption
 */

/** XML 注释；注释里的图号不参与渲染，先整段去掉。 */
const COMMENT = /<!--[\s\S]*?-->/g

/** 不参与渲染的定义块；块内文本不在图面上出现。 */
const NON_VISIBLE_BLOCK = /<(defs|symbol|mask|pattern|marker)\b[^>]*>[\s\S]*?<\/\1\s*>/gi

/** 裁切定义块；单独取出供引用它的图元核对裁切范围。 */
const CLIP_PATH_BLOCK = /<clipPath\b([^>]*)>([\s\S]*?)<\/clipPath\s*>/gi

/** 可见图号文本元素；嵌套 `<tspan>` 随内部内容一并捕获。 */
const TEXT_ELEMENT = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi

/** metadata 元素（自闭合或成对）。 */
const METADATA_ELEMENT = /<metadata\b([^>]*)>/gi

/** 图形元素：判定是否存在图形证据时排除纯 metadata 文档。 */
const GRAPHIC_ELEMENT = /<(path|rect|circle|ellipse|line|polygon|polyline|image|use)\b/gi

/** 标签与属性抓取。 */
const TAG = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g
const ATTRIBUTE = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

/** 图号文本的字面写法：中文、PCT 与 USPTO 三种整数图号。 */
const CAPTION_NUMBER = /^(?:图|Fig\.\s|FIG\.\s)([1-9]\d*)$/

/** 非图号角色但外形像图号文本的前缀。 */
const FIGURE_TEXT_PREFIX = /^(?:图|Fig\.|FIG\.)/i

/** 取捕获组文本；调用方正则的必选分组保证存在。 */
function group(match: ArrayLike<string | undefined>, index: number): string {
  /* v8 ignore next -- 捕获组由调用方正则的必选分组保证存在。 */
  return match[index] ?? ''
}

/** 一条已解析的属性表；键统一小写。 */
type Attributes = Readonly<Record<string, string>>

/**
 * 解析标签属性表中的全部键值对。
 * @param raw - 开标签内属性文本。
 * @returns 小写键到值的映射。
 */
function parseAttributes(raw: string): Attributes {
  const attributes: Record<string, string> = {}
  ATTRIBUTE.lastIndex = 0
  for (const match of raw.matchAll(ATTRIBUTE)) {
    attributes[group(match, 1).toLowerCase()] = match[2] ?? group(match, 3)
  }
  return attributes
}

/**
 * 解析元素的内联 `style` 声明。
 * @param attributes - 元素属性。
 * @returns 小写属性名到值的映射；没有 `style` 时为空。
 */
function styleDeclarations(attributes: Attributes): Readonly<Record<string, string>> {
  const style = attributes['style']
  if (style === undefined) return {}
  const declarations: Record<string, string> = {}
  for (const part of style.split(';')) {
    const separator = part.indexOf(':')
    if (separator < 0) continue
    const name = part.slice(0, separator).trim().toLowerCase()
    const value = part.slice(separator + 1).trim().replace(/\s*!important$/i, '')
    if (name !== '') declarations[name] = value
  }
  return declarations
}

/**
 * 读取元素或内联样式的属性值（内联样式优先）。
 * @param attributes - 元素属性。
 * @param name - 小写 CSS 属性名。
 * @returns 生效值；未声明时 undefined。
 */
function presentationalValue(attributes: Attributes, name: string): string | undefined {
  const inline = styleDeclarations(attributes)[name]
  return inline ?? attributes[name]
}

/**
 * 判断元素（含祖先）是否隐藏了图号文本。
 * @param attributes - 文本自身属性。
 * @param ancestors - 祖先属性，由外到内。
 * @returns 隐藏时为 true。
 */
function isHidden(attributes: Attributes, ancestors: readonly Attributes[]): boolean {
  for (const candidate of [...ancestors, attributes]) {
    const display = presentationalValue(candidate, 'display')?.toLowerCase()
    if (display === 'none') return true
    const visibility = presentationalValue(candidate, 'visibility')?.toLowerCase()
    if (visibility === 'hidden' || visibility === 'collapse') return true
    const opacity = presentationalValue(candidate, 'opacity')
    if (opacity !== undefined && Number(opacity) <= 0) return true
    const fillOpacity = presentationalValue(candidate, 'fill-opacity')
    if (fillOpacity !== undefined && Number(fillOpacity) <= 0) return true
  }
  const inherited = (name: string): string | undefined => {
    const own = presentationalValue(attributes, name)
    if (own !== undefined) return own
    for (const ancestor of ancestors.slice().reverse()) {
      const value = presentationalValue(ancestor, name)
      if (value !== undefined) return value
    }
    return undefined
  }
  const fill = inherited('fill')?.toLowerCase()
  const stroke = inherited('stroke')?.toLowerCase()
  if ((fill === 'none' || fill === 'transparent') && (stroke === undefined || stroke === 'none')) return true
  const fontSize = inherited('font-size')
  if (fontSize !== undefined && parseNumericLength(fontSize) === 0) return true
  return false
}

/**
 * 解析 SVG 长度数值；只取数字前缀，百分比等相对值返回 undefined。
 * @param raw - 长度文本。
 * @returns 数值；无法解析时 undefined。
 */
function parseNumericLength(raw: string): number | undefined {
  const match = /^\s*([+-]?(?:\d+\.\d+|\d+\.?|\.\d+))((?:mm|cm|in|pt|pc|px)?)\s*$/i.exec(raw)
  if (match === null) return undefined
  const value = Number(group(match, 1))
  const unit = group(match, 2).toLowerCase()
  let factor: number
  if (unit === 'mm') factor = 96 / 25.4
  else if (unit === 'cm') factor = 96 / 2.54
  else if (unit === 'in') factor = 96
  else if (unit === 'pt') factor = 96 / 72
  else if (unit === 'pc') factor = 16
  else factor = 1
  return value * factor
}

/** 用户空间到 CSS 像素的换算上下文。 */
type LengthContext = {
  /** 一个用户单位折合多少 CSS 像素。 */
  readonly userUnitPx: number
}

/**
 * 把长度换算为用户坐标。
 * @param raw - 长度文本。
 * @param context - 根视口换算上下文。
 * @returns 用户坐标；无法解析时 undefined。
 */
function coordinateValue(raw: string, context: LengthContext): number | undefined {
  const match = /^\s*([+-]?(?:\d+\.\d+|\d+\.?|\.\d+))((?:mm|cm|in|pt|pc|px)?)(?=$|[\s,])/i.exec(raw)
  if (match === null) return undefined
  const value = Number(group(match, 1))
  const unit = group(match, 2).toLowerCase()
  if (unit === '' || unit === 'px') return value
  const cssPx = parseNumericLength(raw)
  /* v8 ignore next -- match admits the same numeric grammar as parseNumericLength. */
  return cssPx === undefined ? undefined : cssPx / context.userUnitPx
}

/** 视口在用户坐标中的矩形。 */
type ViewportBounds = {
  readonly minX: number
  readonly minY: number
  readonly width: number
  readonly height: number
}

/** 根视口的解析结果。 */
type RootViewport = {
  readonly bounds?: ViewportBounds
  readonly length: LengthContext
}

/**
 * 解析根 `<svg>` 的可见视口与长度换算。
 * @param rootAttributes - 根元素属性。
 * @returns 视口边界与换算上下文；无可用边界时缺省 `bounds`。
 */
function resolveRootViewport(rootAttributes: Attributes): RootViewport {
  const widthPx = rootAttributes['width'] === undefined ? undefined : parseNumericLength(rootAttributes['width'])
  const heightPx = rootAttributes['height'] === undefined ? undefined : parseNumericLength(rootAttributes['height'])
  const viewBox = rootAttributes['viewbox']
  if (viewBox !== undefined) {
    const numbers = viewBox.trim().split(/[\s,]+/).map(Number)
    const [minX = NaN, minY = NaN, width = NaN, height = NaN] = numbers
    if (numbers.length === 4 && numbers.every(Number.isFinite) && width > 0 && height > 0) {
      const userUnitPx = widthPx !== undefined && widthPx > 0 ? widthPx / width : 1
      return { bounds: { minX, minY, width, height }, length: { userUnitPx } }
    }
  }
  if (widthPx !== undefined && heightPx !== undefined && widthPx > 0 && heightPx > 0) {
    return {
      bounds: { minX: 0, minY: 0, width: widthPx, height: heightPx },
      length: { userUnitPx: 1 },
    }
  }
  return { length: { userUnitPx: 1 } }
}

/** 2D 仿射矩阵 `[a, b, c, d, e, f]`。 */
type Matrix = readonly [number, number, number, number, number, number]

/** 单位矩阵。 */
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/**
 * 解析 `transform` 列表中可识别的变换；不能识别的项保持原矩阵跳过。
 * @param raw - `transform` 属性文本。
 * @returns 组合后的仿射矩阵。
 */
function parseTransform(raw: string | undefined): Matrix {
  if (raw === undefined) return IDENTITY
  let matrix = IDENTITY
  const pattern = /(translate|scale|rotate|matrix)\s*\(([^)]*)\)/gi
  for (const match of raw.matchAll(pattern)) {
    const name = group(match, 1).toLowerCase()
    const args = group(match, 2).trim().split(/[\s,]+/).filter(part => part !== '').map(Number)
    if (args.some(value => !Number.isFinite(value))) continue
    const [first = 0, second = 0] = args
    let next: Matrix
    if (name === 'translate') {
      next = [1, 0, 0, 1, first, second]
    } else if (name === 'scale') {
      next = [first, 0, 0, args.length > 1 ? second : first, 0, 0]
    } else if (name === 'rotate') {
      const radians = first * Math.PI / 180
      const cos = Math.cos(radians)
      const sin = Math.sin(radians)
      next = [cos, sin, -sin, cos, 0, 0]
    } else {
      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = args
      next = [a, b, c, d, e, f]
    }
    matrix = multiplyMatrix(matrix, next)
  }
  return matrix
}

/**
 * 矩阵相乘（先应用右矩阵再应用左矩阵）。
 * @param left - 左矩阵。
 * @param right - 右矩阵。
 * @returns 组合矩阵。
 */
function multiplyMatrix(left: Matrix, right: Matrix): Matrix {
  return [
    left[0] * right[0] + left[2] * right[1],
    left[1] * right[0] + left[3] * right[1],
    left[0] * right[2] + left[2] * right[3],
    left[1] * right[2] + left[3] * right[3],
    left[0] * right[4] + left[2] * right[5] + left[4],
    left[1] * right[4] + left[3] * right[5] + left[5],
  ]
}

/**
 * 组合祖先与元素自身的变换矩阵。
 * @param ancestors - 祖先属性，由外到内。
 * @param attributes - 元素自身属性。
 * @returns 组合矩阵。
 */
function elementMatrix(ancestors: readonly Attributes[], attributes: Attributes): Matrix {
  let matrix = IDENTITY
  for (const candidate of [...ancestors, attributes]) {
    matrix = multiplyMatrix(matrix, parseTransform(candidate['transform']))
  }
  return matrix
}

/**
 * 对点应用矩阵。
 * @param matrix - 仿射矩阵。
 * @param x - 原 x。
 * @param y - 原 y。
 * @returns 变换后的点。
 */
function transformPoint(matrix: Matrix, x: number, y: number): readonly [number, number] {
  return [
    matrix[0] * x + matrix[2] * y + matrix[4],
    matrix[1] * x + matrix[3] * y + matrix[5],
  ]
}

/** 文本在用户坐标中的包围盒。 */
type TextBounds = {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
}

/**
 * 把可选坐标换算为用户坐标；缺省或无法解析时按 0 处理。
 * @param raw - 坐标属性原文。
 * @param context - 长度换算上下文。
 * @returns 用户坐标。
 */
function coordinateOrZero(raw: string | undefined, context: LengthContext): number {
  if (raw === undefined) return 0
  return coordinateValue(raw, context) ?? 0
}

/**
 * 估算文本包围盒；用于判断图号是否越出画布或被裁切。
 * @param text - 图号文字。
 * @param attributes - 文本属性。
 * @param ancestors - 祖先属性。
 * @param context - 长度换算上下文。
 * @returns 变换后的包围盒；缺少坐标声明时 undefined。
 */
function estimateTextBounds(
  text: string,
  attributes: Attributes,
  ancestors: readonly Attributes[],
  context: LengthContext,
): TextBounds | undefined {
  const xRaw = attributes['x']
  const yRaw = attributes['y']
  const dxRaw = attributes['dx']
  const dyRaw = attributes['dy']
  const hasTransform = [...ancestors, attributes].some(candidate => candidate['transform'] !== undefined)
  const hasClip = [...ancestors, attributes].some(candidate => candidate['clip-path'] !== undefined)
  if (xRaw === undefined && yRaw === undefined && dxRaw === undefined && dyRaw === undefined
    && !hasTransform && !hasClip) return undefined
  const x = coordinateOrZero(xRaw, context) + coordinateOrZero(dxRaw, context)
  const y = coordinateOrZero(yRaw, context) + coordinateOrZero(dyRaw, context)
  const rawFont = presentationalValue(attributes, 'font-size')
  const font = rawFont === undefined ? 16 : coordinateValue(rawFont, context) ?? 16
  let emWidth = 0
  for (const char of text) {
    const code = char.charCodeAt(0)
    if (code >= 0x3400 && code <= 0x9fff) emWidth += 1
    else if (/[A-Za-z0-9]/.test(char)) emWidth += 0.6
    else emWidth += 0.5
  }
  emWidth *= font
  const anchor = presentationalValue(attributes, 'text-anchor')?.toLowerCase()
  let startX = x
  if (anchor === 'middle') startX = x - emWidth / 2
  else if (anchor === 'end') startX = x - emWidth
  const matrix = elementMatrix(ancestors, attributes)
  const corners = [
    transformPoint(matrix, startX, y - font * 0.8),
    transformPoint(matrix, startX + emWidth, y - font * 0.8),
    transformPoint(matrix, startX, y + font * 0.2),
    transformPoint(matrix, startX + emWidth, y + font * 0.2),
  ]
  return {
    minX: Math.min(...corners.map(point => point[0])),
    maxX: Math.max(...corners.map(point => point[0])),
    minY: Math.min(...corners.map(point => point[1])),
    maxY: Math.max(...corners.map(point => point[1])),
  }
}

/**
 * 解析裁切路径的矩形范围；非矩形裁切返回 undefined。
 * @param inner - `<clipPath>` 内容。
 * @param context - 长度换算上下文。
 * @returns 裁切矩形；无法解析时 undefined。
 */
function clipRectBounds(inner: string, context: LengthContext): ViewportBounds | undefined {
  const rect = /<rect\b([^>]*)\/?>/i.exec(inner)
  if (rect === null) return undefined
  const attributes = parseAttributes(group(rect, 1))
  const width = attributes['width'] === undefined ? undefined : coordinateValue(attributes['width'], context)
  const height = attributes['height'] === undefined ? undefined : coordinateValue(attributes['height'], context)
  if (width === undefined || height === undefined || width <= 0 || height <= 0) return undefined
  const minX = attributes['x'] === undefined ? 0 : coordinateValue(attributes['x'], context) ?? 0
  const minY = attributes['y'] === undefined ? 0 : coordinateValue(attributes['y'], context) ?? 0
  return { minX, minY, width, height }
}

/**
 * 判断文本包围盒是否完整落在裁切矩形内。
 * @param bounds - 文本包围盒。
 * @param clip - 裁切矩形。
 * @returns 完整可见时为 true。
 */
function withinBounds(bounds: TextBounds, clip: ViewportBounds): boolean {
  return bounds.minX >= clip.minX
    && bounds.maxX <= clip.minX + clip.width
    && bounds.minY >= clip.minY
    && bounds.maxY <= clip.minY + clip.height
}

/** 扫描到的文本元素。 */
type ScannedText = {
  readonly attributes: Attributes
  readonly ancestors: readonly Attributes[]
  readonly text: string
  readonly hidden: boolean
  readonly cropped: boolean
}

/**
 * 扫描 SVG 中全部 `<text>` 元素，记录祖先、隐藏与裁切状态。
 * @param source - 去除注释后的 SVG 文本。
 * @param root - 根视口解析结果。
 * @param clipPaths - 裁切路径定义。
 * @returns 文本扫描结果。
 */
function scanTexts(
  source: string,
  root: RootViewport,
  clipPaths: ReadonlyMap<string, string>,
): ScannedText[] {
  const texts: ScannedText[] = []
  const stack: Attributes[] = []
  let cursor = 0
  TEXT_ELEMENT.lastIndex = 0
  for (const match of source.matchAll(TEXT_ELEMENT)) {
    const index = match.index
    scanTagRange(source.slice(cursor, index), stack)
    const attributes = parseAttributes(group(match, 1))
    const text = group(match, 2).replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').trim()
    const ancestors = [...stack]
    const hidden = isHidden(attributes, ancestors)
    let cropped = false
    if (!hidden && text !== '') {
      const bounds = estimateTextBounds(text, attributes, ancestors, root.length)
      if (bounds !== undefined) {
        const viewport = root.bounds
        if (viewport !== undefined && !withinBounds(bounds, viewport)) cropped = true
        const clipReference = [...ancestors, attributes]
          .map(candidate => candidate['clip-path'])
          .find(value => value !== undefined)
        if (!cropped && clipReference !== undefined) {
          const reference = /url\(\s*#([^)\s]+)\s*\)/i.exec(clipReference)
          if (reference !== null) {
            const inner = clipPaths.get(group(reference, 1))
            const clip = inner === undefined ? undefined : clipRectBounds(inner, root.length)
            if (clip === undefined || !withinBounds(bounds, clip)) cropped = true
          }
        }
      }
    }
    texts.push({ attributes, ancestors, text, hidden, cropped })
    cursor = index + match[0].length
  }
  return texts
}

/**
 * 用标签扫描维护祖先栈；调用方只传入不包含文本元素开闭标签的区间。
 * @param range - SVG 片段。
 * @param stack - 祖先属性栈（原地更新）。
 */
function scanTagRange(range: string, stack: Attributes[]): void {
  TAG.lastIndex = 0
  for (const match of range.matchAll(TAG)) {
    const closing = group(match, 1) === '/'
    const name = group(match, 2).toLowerCase()
    const selfClosing = group(match, 4) === '/'
    if (name === 'svg' || name === 'g' || name === 'a' || name === 'switch') {
      if (closing) stack.pop()
      else if (!selfClosing) stack.push(parseAttributes(group(match, 3)))
    }
  }
}

/**
 * 从可见图号文本解析图号整数；必须是完整的整数图号。
 * @param text - 图号文本。
 * @returns 图号；不是合法整数图号时 undefined。
 */
export function parseCaptionFigureNumber(text: string): number | undefined {
  const match = CAPTION_NUMBER.exec(text.trim())
  return match === null ? undefined : Number(group(match, 1))
}

/** 图号证据问题码。 */
export type SvgCaptionIssueCode =
  | 'caption-missing'
  | 'caption-mismatch'
  | 'caption-duplicate'
  | 'caption-hidden'
  | 'caption-cropped'
  | 'caption-non-caption-text'
  | 'caption-invalid-text'
  | 'caption-metadata-only'
  | 'caption-metadata-mismatch'
  | 'caption-outlined-unverified'
  | 'caption-declaration-unverified'
  | 'caption-declaration-missing'
  | 'caption-document-duplicate'

/** 一条图号证据问题。 */
export type SvgCaptionIssue = {
  /** 稳定问题码。 */
  readonly code: SvgCaptionIssueCode
  /** 面向模型与代理师的中文说明。 */
  readonly message: string
}

/** 图号核验状态。 */
export type SvgCaptionStatus = 'passed' | 'failed' | 'not_assessed'

/** 通过核验时采用的证据类别。 */
export type SvgCaptionEvidenceKind =
  | 'visible-text'
  | 'outlined-binding'
  | 'declaration-binding'
  | 'document'
  | 'none'

/** 绑定与最终图面复核信息；只有绑定图号与期望一致且复核通过时才放行转路径/位图。 */
export type SvgCaptionBinding = {
  /** 验收绑定声明的图号。 */
  readonly figureNumber: number
  /** 最终图面复核是否已通过。 */
  readonly finalReviewPassed: boolean
  /** 复核或审批引用；只用于展示。 */
  readonly reference?: string
}

/** 图号核验选项。 */
export type SvgCaptionCheckOptions = {
  /** 期望图号（1 起）；缺省只做结构核验。 */
  readonly expectedFigureNumber?: number
  /** 期望的可见图号范围（按图序）；用于多幅拼版页的整页核验。 */
  readonly expectedFigureNumbers?: readonly number[]
  /** 期望图号文本；缺省按期望图号生成「图N」。 */
  readonly expectedCaption?: string
  /** 来源声明：图号已在图内；只表达来源声明，不能单独作为图号证据。 */
  readonly captionInImage?: boolean
  /** 图号由文档承载：图内不得重复绘制可见图号或写入图号 metadata。 */
  readonly documentCarriesCaption?: boolean
  /** 验收绑定与最终图面复核结果；用于放行文字转路径或位图声明。 */
  readonly captionBinding?: SvgCaptionBinding
}

/** SVG 图号证据核验结果。 */
export type SvgCaptionCheckResult = {
  /** 可见的图号文本，按文档顺序。 */
  readonly visibleCaptions: readonly string[]
  /** 可见图号文本中能严格解析出的图号整数。 */
  readonly visibleFigureNumbers: readonly number[]
  /** 图号 metadata 声明值。 */
  readonly metadataCaptions: readonly string[]
  /** 图内是否存在可见图形元素（用于区分纯 metadata 与转路径轮廓）。 */
  readonly hasGraphicContent: boolean
  /** 核验状态。 */
  readonly status: SvgCaptionStatus
  /** 通过时采用的证据类别。 */
  readonly evidence: SvgCaptionEvidenceKind
  /** 问题列表。 */
  readonly issues: readonly SvgCaptionIssue[]
}

/**
 * 解析字体等绝对长度（供外部诊断复用）。
 * @param raw - 长度文本。
 * @returns 数值；无法解析时 undefined。
 */
export function captionLengthValue(raw: string): number | undefined {
  return parseNumericLength(raw)
}

/**
 * 核验一段 SVG 的图号证据。
 * @param svg - SVG 文本。
 * @param options - 期望图号、来源声明、文档承载与绑定复核。
 * @returns 可见图号、metadata、状态与问题列表。
 * @throws RangeError `expectedFigureNumber` 不是正整数时。
 */
export function checkSvgCaptionEvidence(
  svg: string,
  options: SvgCaptionCheckOptions = {},
): SvgCaptionCheckResult {
  const expectedNumber = options.expectedFigureNumber
  if (expectedNumber !== undefined && (!Number.isInteger(expectedNumber) || expectedNumber < 1)) {
    throw /* plain-error: 公开核验函数的调用方契约要求正整数图号；违反时按文档 @throws RangeError 报错 */ new RangeError(`期望图号必须是正整数：${String(expectedNumber)}`)
  }
  const expectedRange = options.expectedFigureNumbers
  if (expectedRange !== undefined
    && (expectedRange.length === 0 || expectedRange.some(number => !Number.isInteger(number) || number < 1))) {
    throw /* plain-error: 公开核验函数的调用方契约要求非空正整数图号数组；违反时按文档 @throws RangeError 报错 */ new RangeError('期望图号范围必须是非空正整数数组')
  }
  const expectedText = options.expectedCaption ?? (expectedNumber === undefined ? undefined : `图${String(expectedNumber)}`)
  const cleaned = svg.replace(COMMENT, '')
  const clipPaths = new Map<string, string>()
  CLIP_PATH_BLOCK.lastIndex = 0
  for (const match of cleaned.matchAll(CLIP_PATH_BLOCK)) {
    const id = parseAttributes(group(match, 1))['id']
    if (id !== undefined) clipPaths.set(id, group(match, 2))
  }
  CLIP_PATH_BLOCK.lastIndex = 0
  const withoutClips = cleaned.replace(CLIP_PATH_BLOCK, '')
  const visibleSource = withoutClips.replace(NON_VISIBLE_BLOCK, '')
  const rootTag = /<svg\b([^>]*)>/i.exec(visibleSource)
  const rootAttributes = rootTag === null ? {} : parseAttributes(group(rootTag, 1))
  const root = resolveRootViewport(rootAttributes)
  const texts = scanTexts(visibleSource, root, clipPaths)
  const metadataCaptions: string[] = []
  METADATA_ELEMENT.lastIndex = 0
  for (const match of visibleSource.matchAll(METADATA_ELEMENT)) {
    const value = parseAttributes(group(match, 1))['data-dsh-caption']?.trim()
    if (value !== undefined && value !== '') metadataCaptions.push(value)
  }
  GRAPHIC_ELEMENT.lastIndex = 0
  const hasGraphicContent = GRAPHIC_ELEMENT.test(visibleSource)
  GRAPHIC_ELEMENT.lastIndex = 0
  return evaluateCaptionEvidence({
    texts,
    metadataCaptions,
    hasGraphicContent,
    expectedNumber,
    expectedText,
    options,
  })
}

/**
 * 汇总文本、metadata 与选项，给出图号核验结果。
 * @param input - 已扫描的 SVG 事实与核验选项。
 * @returns 核验结果。
 */
function evaluateCaptionEvidence(input: {
  readonly texts: readonly ScannedText[]
  readonly metadataCaptions: readonly string[]
  readonly hasGraphicContent: boolean
  readonly expectedNumber: number | undefined
  readonly expectedText: string | undefined
  readonly options: SvgCaptionCheckOptions
}): SvgCaptionCheckResult {
  const { texts, metadataCaptions, expectedNumber, expectedText, options } = input
  const issues: SvgCaptionIssue[] = []
  const roleTexts = texts.filter(text => text.attributes['data-dsh-role']?.split(/\s+/).includes('caption') === true)
  const visibleCaptions = roleTexts.filter(text => !text.hidden && !text.cropped && text.text !== '').map(text => text.text)
  const visibleFigureNumbers = visibleCaptions
    .map(parseCaptionFigureNumber)
    .filter((value): value is number => value !== undefined)
  const add = (code: SvgCaptionIssueCode, message: string): void => {
    issues.push({ code, message })
  }

  for (const text of roleTexts) {
    if (text.text === '') continue
    if (text.hidden) add('caption-hidden', `图号文本「${text.text}」被隐藏，不能作为可见图号证据`)
    if (text.cropped) add('caption-cropped', `图号文本「${text.text}」超出画布或被裁切，不能作为完整可见图号`)
    if (!text.hidden && !text.cropped && parseCaptionFigureNumber(text.text) === undefined) {
      add('caption-invalid-text', `「${text.text}」不是可绑定的整数图号（如「图1」）；图1A/1B 或带其他文字不得静默改号`)
    }
  }
  for (const text of texts) {
    const isCaptionRole = text.attributes['data-dsh-role']?.split(/\s+/).includes('caption') === true
    if (isCaptionRole || text.hidden || text.cropped || text.text === '') continue
    if (FIGURE_TEXT_PREFIX.test(text.text)) {
      add('caption-non-caption-text', `图面文字「${text.text}」缺少 caption 角色，不能作为图号证据`)
    }
  }
  if (new Set(visibleCaptions).size < visibleCaptions.length
    || new Set(visibleFigureNumbers).size < visibleFigureNumbers.length) {
    add('caption-duplicate', `图面出现重复图号文本：${visibleCaptions.join('、')}；同一图幅图号不得重复`)
  }
  if (new Set(metadataCaptions).size < metadataCaptions.length) {
    add('caption-duplicate', `图面出现重复图号 metadata：${metadataCaptions.join('、')}`)
  }
  const expectedRange = options.expectedFigureNumbers
  if (expectedText !== undefined) {
    const mismatched = metadataCaptions.find(value => value !== expectedText)
    if (mismatched !== undefined) {
      add('caption-metadata-mismatch', `图号 metadata「${mismatched}」与期望图号「${expectedText}」不一致`)
    }
  } else if (expectedRange !== undefined) {
    const expectedCaptions = expectedRange.map(number => `图${String(number)}`)
    const mismatched = metadataCaptions.find(value => !expectedCaptions.includes(value))
    if (mismatched !== undefined) {
      add('caption-metadata-mismatch', `图号 metadata「${mismatched}」不在期望图号范围 ${expectedCaptions.join('、')} 内`)
    }
  } else if (visibleCaptions.length > 0 && metadataCaptions.length > 0) {
    const visibleSet = [...new Set(visibleCaptions)].sort()
    const metadataSet = [...new Set(metadataCaptions)].sort()
    if (visibleSet.length !== metadataSet.length || visibleSet.some((value, index) => value !== metadataSet[index])) {
      add('caption-metadata-mismatch', `图号 metadata「${metadataCaptions.join('、')}」与可见图号「${visibleCaptions.join('、')}」不一致`)
    }
  }
  if (
    options.captionBinding !== undefined
    && expectedNumber !== undefined
    && options.captionBinding.figureNumber !== expectedNumber
  ) {
    add(
      'caption-mismatch',
      `验收绑定图号 ${String(options.captionBinding.figureNumber)} 与期望图号「图${String(expectedNumber)}」不一致`,
    )
  }
  if (options.documentCarriesCaption === true) {
    const drawn = visibleCaptions.length > 0 || metadataCaptions.length > 0 || roleTexts.some(text => text.text !== '')
      || options.captionInImage === true
    if (drawn) {
      add('caption-document-duplicate', '图号由文档承载时不得在图内重复绘制图号文本或写入图号 metadata')
    }
    const failed = issues.length > 0
    return result(visibleCaptions, visibleFigureNumbers, metadataCaptions, input.hasGraphicContent,
      failed ? 'failed' : 'passed', failed ? 'none' : 'document', issues)
  }
  if (visibleCaptions.length > 0) {
    if (expectedRange !== undefined) {
      const expectedCaptions = expectedRange.map(number => `图${String(number)}`)
      if (visibleCaptions.length !== expectedCaptions.length
        || visibleCaptions.some((caption, index) => caption !== expectedCaptions[index])) {
        add('caption-mismatch', `可见图号范围「${visibleCaptions.join('、')}」与期望范围「${expectedCaptions.join('、')}」不一致`)
      }
    } else if (expectedText !== undefined) {
      if (visibleCaptions.length !== 1 || visibleCaptions[0] !== expectedText) {
        add('caption-mismatch', `可见图号「${visibleCaptions.join('、')}」与期望图号「${expectedText}」不一致`)
      }
    }
    const failed = issues.length > 0
    return result(visibleCaptions, visibleFigureNumbers, metadataCaptions, input.hasGraphicContent,
      failed ? 'failed' : 'passed', failed ? 'none' : 'visible-text', issues)
  }
  if (issues.length > 0) {
    return result(visibleCaptions, visibleFigureNumbers, metadataCaptions, input.hasGraphicContent, 'failed', 'none', issues)
  }
  if (metadataCaptions.length > 0) {
    if (!input.hasGraphicContent) {
      add('caption-metadata-only', '图面只有图号 metadata、没有图形证据；纯 metadata 不能证明可见图号')
      return result(visibleCaptions, visibleFigureNumbers, metadataCaptions, input.hasGraphicContent, 'failed', 'none', issues)
    }
    const binding = options.captionBinding
    if (binding !== undefined && binding.figureNumber === expectedNumber && binding.finalReviewPassed) {
      return result(visibleCaptions, visibleFigureNumbers, metadataCaptions, input.hasGraphicContent,
        'passed', 'outlined-binding', issues)
    }
    add('caption-outlined-unverified', '图面只有图号 metadata 与轮廓线索；data-dsh-caption 只辅助转路径追踪，需绑定与最终图面复核确认图号')
    return result(visibleCaptions, visibleFigureNumbers, metadataCaptions, input.hasGraphicContent,
      'not_assessed', 'none', issues)
  }
  if (options.captionInImage === true) {
    add('caption-declaration-unverified', 'captionInImage 只表达图号在图内的来源声明，无法核验可见图号与图序；需绑定与最终图面复核确认')
    return result(visibleCaptions, visibleFigureNumbers, metadataCaptions, input.hasGraphicContent,
      'not_assessed', 'none', issues)
  }
  add('caption-missing', '图面缺少可见图号文本（data-dsh-role="caption"）')
  return result(visibleCaptions, visibleFigureNumbers, metadataCaptions, input.hasGraphicContent, 'failed', 'none', issues)
}

/**
 * 包装图号核验结果。
 * @param visibleCaptions - 可见图号文本。
 * @param visibleFigureNumbers - 可见图号整数。
 * @param metadataCaptions - 图号 metadata 声明。
 * @param hasGraphicContent - 是否有图形元素。
 * @param status - 状态。
 * @param evidence - 证据类别。
 * @param issues - 问题列表。
 * @returns 核验结果。
 */
function result(
  visibleCaptions: readonly string[],
  visibleFigureNumbers: readonly number[],
  metadataCaptions: readonly string[],
  hasGraphicContent: boolean,
  status: SvgCaptionStatus,
  evidence: SvgCaptionEvidenceKind,
  issues: readonly SvgCaptionIssue[],
): SvgCaptionCheckResult {
  return {
    visibleCaptions,
    visibleFigureNumbers,
    metadataCaptions,
    hasGraphicContent,
    status,
    evidence,
    issues,
  }
}

/**
 * 核验位图的图号来源声明与绑定。
 *
 * 位图无法读取图号；`captionInImage` 只表达来源声明。只有绑定图号与期望一致且最终
 * 图面复核通过时才放行；否则记未评估，不自动放行。
 * @param options - 期望图号、来源声明、文档承载与绑定复核。
 * @returns 核验结果。
 * @throws RangeError `expectedFigureNumber` 不是正整数时。
 */
export function checkDeclaredCaptionEvidence(
  options: SvgCaptionCheckOptions & { readonly expectedFigureNumber: number },
): SvgCaptionCheckResult {
  const { expectedFigureNumber, expectedCaption, captionInImage, documentCarriesCaption, captionBinding } = options
  if (!Number.isInteger(expectedFigureNumber) || expectedFigureNumber < 1) {
    throw /* plain-error: 公开核验函数的调用方契约要求正整数图号；违反时按文档 @throws RangeError 报错 */ new RangeError(`期望图号必须是正整数：${String(expectedFigureNumber)}`)
  }
  const expectedText = expectedCaption ?? `图${String(expectedFigureNumber)}`
  const issues: SvgCaptionIssue[] = []
  const empty = (status: SvgCaptionStatus, evidence: SvgCaptionEvidenceKind): SvgCaptionCheckResult => ({
    visibleCaptions: [],
    visibleFigureNumbers: [],
    metadataCaptions: [],
    hasGraphicContent: false,
    status,
    evidence,
    issues,
  })
  if (captionBinding !== undefined && captionBinding.figureNumber !== expectedFigureNumber) {
    issues.push({
      code: 'caption-mismatch',
      message: `验收绑定图号 ${String(captionBinding.figureNumber)} 与期望图号「${expectedText}」不一致`,
    })
    return empty('failed', 'none')
  }
  if (documentCarriesCaption === true) {
    if (captionInImage === true) {
      issues.push({
        code: 'caption-document-duplicate',
        message: '图号由文档承载时不得再声明图号在图内或重复绘制',
      })
      return empty('failed', 'none')
    }
    return empty('passed', 'document')
  }
  if (captionBinding !== undefined && captionBinding.finalReviewPassed) {
    return empty('passed', 'declaration-binding')
  }
  if (captionInImage === true) {
    issues.push({
      code: 'caption-declaration-unverified',
      message: `captionInImage 只表达图号在图内的来源声明；位图无法核验期望图号「${expectedText}」，需绑定与最终图面复核确认`,
    })
    return empty('not_assessed', 'none')
  }
  issues.push({
    code: 'caption-declaration-missing',
    message: `位图无法核验图号；captionInImage 只表达来源声明，仍需绑定与最终图面复核确认期望图号「${expectedText}」`,
  })
  return empty('not_assessed', 'none')
}

/**
 * 判断 SVG 是否通过图号核验；不带选项时只要求存在一个合法可见图号。
 * @param svg - SVG 文本。
 * @param options - 可选期望图号与证据选项。
 * @returns 核验状态为 `passed` 时为 true。
 */
export function svgHasCaptionEvidence(svg: string, options: SvgCaptionCheckOptions = {}): boolean {
  return checkSvgCaptionEvidence(svg, options).status === 'passed'
}
