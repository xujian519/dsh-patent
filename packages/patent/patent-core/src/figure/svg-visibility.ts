/**
 * SVG 文本可见性扫描：按渲染语义计算 `<text>` 的可见文字、祖先与嵌入样式表。
 *
 * 图号证据与落版检查必须对“可见”采用同一事实源：隐藏的 `tspan`、隐藏祖先的
 * `display`/`visibility`/`opacity`、嵌入 `<style>` 的标签/class/id 规则、透明
 * 填充、零字号与非渲染容器都不能算可见。遇到无法解析的样式表选择器或 at-rule
 * 时不默认可信，而是把文本标为可见性未验证，由调用方按未评估处理。
 * @module @deepseek-ai/dsh-patent-core/figure/svg-visibility
 */

/** 单个 SVG 元素的属性表；键统一小写。 */
export type SvgAttributeMap = Readonly<Record<string, string>>

/** 一个 `<text>` 元素的可见性扫描结果。 */
export type SvgScannedText = {
  /** `<text>` 自身属性。 */
  readonly attributes: SvgAttributeMap
  /** 祖先属性，由外到内，不含 `<text>` 自身。 */
  readonly ancestors: readonly SvgAttributeMap[]
  /** 全部文本内容（去除首尾空白并折叠空白），包括被隐藏的子节点。 */
  readonly rawText: string
  /** 实际渲染的文本内容（去除首尾空白并折叠空白）。 */
  readonly visibleText: string
  /** 全部文本均不渲染时为 true。 */
  readonly hidden: boolean
  /** 一部分文本被隐藏、仍有一部分可见时为 true。 */
  readonly partiallyHidden: boolean
  /** 存在无法证明可见性的样式规则时为 true。 */
  readonly visibilityUnverified: boolean
}

/** SVG 文本可见性扫描结果。 */
export type SvgTextScanResult = {
  /** 文档顺序的 `<text>` 元素。 */
  readonly texts: readonly SvgScannedText[]
  /** 文档含无法解析的样式规则时为 true。 */
  readonly styleUnverified: boolean
}

const COMMENT = /<!--[\s\S]*?-->/g
const PROCESSING_INSTRUCTION = /<\?[\s\S]*?\?>/g
const DOCTYPE = /<!DOCTYPE[^>]*>/gi
const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi
const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^"'>])*?)(\/?)>/g
const ATTRIBUTE = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

const VISIBILITY_PROPERTIES: ReadonlySet<string> = new Set([
  'display', 'visibility', 'opacity', 'fill', 'stroke', 'fill-opacity', 'font-size', 'transform',
])
const NON_RENDERED_CONTAINERS: ReadonlySet<string> = new Set([
  'defs', 'symbol', 'mask', 'pattern', 'marker', 'clippath', 'metadata', 'title',
  'desc', 'style', 'script', 'lineargradient', 'radialgradient', 'filter', 'foreignobject',
])

type ParsedNode = {
  readonly name: string
  readonly attributes: SvgAttributeMap
  readonly children: (ParsedNode | string)[]
}

type CssDeclaration = { readonly value: string; readonly important: boolean }

type SimpleSelector = {
  readonly tag?: string
  readonly id?: string
  readonly classes: readonly string[]
}

type CssRule = {
  readonly selector: SimpleSelector
  readonly specificity: readonly [number, number, number]
  readonly declarations: Readonly<Record<string, CssDeclaration>>
  readonly order: number
}

type Stylesheet = {
  readonly rules: readonly CssRule[]
  readonly unverified: boolean
}

type InheritedStyle = {
  readonly visibility?: string
  readonly opacity?: string
  readonly fill?: string
  readonly stroke?: string
  readonly fillOpacity?: string
  readonly fontSize?: string
}

type WalkState = {
  readonly inherited: InheritedStyle
  readonly hardHidden: boolean
  readonly visible: boolean
  readonly unverified: boolean
}

function group(match: ArrayLike<string | undefined>, index: number): string {
  /* v8 ignore next -- 捕获组由调用方正则的必选分组保证存在。 */
  return match[index] ?? ''
}

/**
 * Parse one SVG start-tag attribute string into a lowercase-keyed map.
 * @param raw - Attribute text from a start tag.
 * @returns Lowercase attribute names mapped to their raw values.
 */
export function parseSvgAttributes(raw: string): SvgAttributeMap {
  const attributes: Record<string, string> = {}
  ATTRIBUTE.lastIndex = 0
  for (const match of raw.matchAll(ATTRIBUTE)) {
    attributes[group(match, 1).toLowerCase()] = match[2] ?? group(match, 3)
  }
  return attributes
}

function parseDeclarations(raw: string): Record<string, CssDeclaration> {
  const declarations: Record<string, CssDeclaration> = {}
  for (const part of raw.split(';')) {
    const separator = part.indexOf(':')
    if (separator < 0) continue
    const name = part.slice(0, separator).trim().toLowerCase()
    if (name === '') continue
    let value = part.slice(separator + 1).trim()
    const important = /!\s*important\s*$/i.test(value)
    value = value.replace(/!\s*important\s*$/i, '').trim()
    if (value === '') continue
    declarations[name] = { value, important }
  }
  return declarations
}

function parseSimpleSelector(raw: string): SimpleSelector | undefined {
  if (raw === '') return undefined
  if (raw === '*') return { classes: [] }
  let cursor = 0
  let tag: string | undefined
  if (/^[A-Za-z_]/.test(raw)) {
    const match = /^[A-Za-z_][\w:-]*/.exec(raw)
    /* v8 ignore next -- 正则与上面的首字符判断一致。 */
    if (match === null) return undefined
    tag = match[0].toLowerCase()
    cursor = match[0].length
  }
  let id: string | undefined
  const classes: string[] = []
  while (cursor < raw.length) {
    const marker = raw[cursor]
    if (marker !== '.' && marker !== '#') return undefined
    const match = /^[A-Za-z_][\w-]*/.exec(raw.slice(cursor + 1))
    if (match === null) return undefined
    if (marker === '.') {
      classes.push(match[0])
    } else {
      if (id !== undefined) return undefined
      id = match[0]
    }
    cursor += 1 + match[0].length
  }
  return {
    ...(tag === undefined ? {} : { tag }),
    ...(id === undefined ? {} : { id }),
    classes,
  }
}

function parseStylesheet(css: string): Stylesheet {
  const rules: CssRule[] = []
  let unverified = false
  let order = 0
  let cursor = 0
  while (cursor < css.length) {
    const open = css.indexOf('{', cursor)
    if (open < 0) break
    const prelude = css.slice(cursor, open).trim()
    const close = css.indexOf('}', open + 1)
    if (close < 0) {
      unverified = true
      break
    }
    const body = css.slice(open + 1, close)
    if (prelude === '' || prelude.startsWith('@') || body.includes('{') || body.includes('}')) {
      unverified = true
      cursor = close + 1
      continue
    }
    const declarations = parseDeclarations(body)
    for (const rawSelector of prelude.split(',')) {
      const selector = parseSimpleSelector(rawSelector.trim())
      if (selector === undefined) {
        unverified = true
        continue
      }
      rules.push({
        selector,
        specificity: [
          selector.id === undefined ? 0 : 1,
          selector.classes.length,
          selector.tag === undefined || selector.tag === '*' ? 0 : 1,
        ],
        declarations,
        order: order++,
      })
    }
    cursor = close + 1
  }
  return { rules, unverified }
}

function extractStyles(markup: string): { readonly css: string; readonly markup: string } {
  const blocks: string[] = []
  STYLE_BLOCK.lastIndex = 0
  const stripped = markup.replace(STYLE_BLOCK, (_match, body: string) => {
    blocks.push(body)
    return ''
  })
  const css = blocks
    .join('\n')
    .replace(/<!\[CDATA\[/g, '')
    .replace(/\]\]>/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  return { css, markup: stripped }
}

function parseTree(markup: string): ParsedNode {
  const root: ParsedNode = { name: '#document', attributes: {}, children: [] }
  const stack: ParsedNode[] = [root]
  let cursor = 0
  TAG.lastIndex = 0
  const appendText = (text: string): void => {
    if (text === '') return
    stack[stack.length - 1]?.children.push(text)
  }
  for (const match of markup.matchAll(TAG)) {
    const index = match.index
    appendText(markup.slice(cursor, index))
    const closing = group(match, 1) === '/'
    const name = group(match, 2).toLowerCase()
    const selfClosing = group(match, 4) === '/'
    if (closing) {
      for (let position = stack.length - 1; position > 0; position -= 1) {
        if (stack[position]?.name === name) {
          stack.length = position
          break
        }
      }
    } else {
      const node: ParsedNode = {
        name,
        attributes: parseSvgAttributes(group(match, 3)),
        children: [],
      }
      stack[stack.length - 1]?.children.push(node)
      if (!selfClosing) stack.push(node)
    }
    cursor = index + match[0].length
  }
  appendText(markup.slice(cursor))
  return root
}

function selectorMatches(selector: SimpleSelector, node: ParsedNode): boolean {
  if (selector.tag !== undefined && selector.tag !== '*' && selector.tag !== node.name) return false
  if (selector.id !== undefined && selector.id !== node.attributes['id']) return false
  if (selector.classes.length > 0) {
    const classes = new Set((node.attributes['class'] ?? '').split(/\s+/).filter(Boolean))
    if (selector.classes.some(name => !classes.has(name))) return false
  }
  return true
}

function priorityGreater(
  left: readonly number[],
  right: readonly number[],
): boolean {
  for (let index = 0; index < left.length - 1; index += 1) {
    const a = left[index] as number
    const b = right[index] as number
    if (a !== b) return a > b
  }
  return (left[left.length - 1] as number) > (right[right.length - 1] as number)
}

function computedVisibilityDeclarations(
  node: ParsedNode,
  stylesheet: Stylesheet,
): Readonly<Record<string, string>> {
  const winners = new Map<string, { readonly value: string; readonly priority: readonly number[] }>()
  const consider = (
    name: string,
    value: string,
    important: boolean,
    inline: boolean,
    specificity: readonly [number, number, number],
    order: number,
  ): void => {
    if (!VISIBILITY_PROPERTIES.has(name)) return
    const priority = [
      important ? 1 : 0,
      inline ? 1 : 0,
      specificity[0],
      specificity[1],
      specificity[2],
      order,
    ]
    const existing = winners.get(name)
    if (existing === undefined || priorityGreater(priority, existing.priority)) {
      winners.set(name, { value, priority })
    }
  }
  for (const name of VISIBILITY_PROPERTIES) {
    const value = node.attributes[name]
    if (value !== undefined) consider(name, value, false, false, [0, 0, 0], -1)
  }
  for (const rule of stylesheet.rules) {
    if (!selectorMatches(rule.selector, node)) continue
    for (const [name, declaration] of Object.entries(rule.declarations)) {
      consider(name, declaration.value, declaration.important, false, rule.specificity, rule.order)
    }
  }
  const inline = parseDeclarations(node.attributes['style'] ?? '')
  for (const [name, declaration] of Object.entries(inline)) {
    consider(name, declaration.value, declaration.important, true, [0, 0, 0], 1_000_000)
  }
  const result: Record<string, string> = {}
  for (const [name, winner] of winners) result[name] = winner.value
  return result
}

function numericAtMostZero(raw: string | undefined): boolean {
  if (raw === undefined) return false
  const value = Number.parseFloat(raw)
  return Number.isFinite(value) && value <= 0
}

const FONT_SIZE_KEYWORDS: ReadonlySet<string> = new Set([
  'xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large',
  'smaller', 'larger', 'inherit', 'initial', 'unset', 'revert',
])

function fontSizeState(raw: string | undefined): { readonly hidden: boolean; readonly unverified: boolean } {
  if (raw === undefined) return { hidden: false, unverified: false }
  const normalized = raw.trim().toLowerCase()
  if (FONT_SIZE_KEYWORDS.has(normalized)) return { hidden: false, unverified: false }
  const match = /^([+-]?(?:\d+\.\d+|\d+\.?|\.\d+))(?:[a-z%]+)?$/i.exec(normalized)
  if (match === null) return { hidden: false, unverified: true }
  return { hidden: Number(group(match, 1)) <= 0, unverified: false }
}

const NON_HIDING_TRANSFORM = new RegExp(
  '^(?:translate|translatex|translatey|translatez|translate3d|rotate|rotatex|'
  + 'rotatey|rotatez|rotate3d|skew|skewx|skewy|perspective)$',
  'u',
)

function numericArgs(raw: string): number[] | undefined {
  const parts = raw.trim().split(/[\s,]+/u).filter(part => part !== '')
  if (parts.length === 0) return undefined
  const values = parts.map(part => Number.parseFloat(part))
  return values.some(value => !Number.isFinite(value)) ? undefined : values
}

function transformState(raw: string | undefined): { readonly hidden: boolean; readonly unverified: boolean } {
  if (raw === undefined) return { hidden: false, unverified: false }
  const normalized = raw.trim().toLowerCase()
  if (normalized === '' || normalized === 'none') return { hidden: false, unverified: false }
  let hidden = false
  let cursor = 0
  for (const match of normalized.matchAll(/([a-z0-9]+)\(([^)]*)\)/g)) {
    if (normalized.slice(cursor, match.index).trim() !== '') return { hidden: false, unverified: true }
    cursor = match.index + match[0].length
    const name = group(match, 1)
    const args = numericArgs(group(match, 2))
    if (args === undefined) return { hidden: false, unverified: true }
    if (name === 'scale' || name === 'scalex' || name === 'scaley' || name === 'scale3d') {
      if (args.some(value => value <= 0)) hidden = true
      continue
    }
    if (name === 'matrix') {
      if (args.length !== 6) return { hidden: false, unverified: true }
      const [a, b, c, d] = args as [number, number, number, number, number, number]
      if (Math.abs(a * d - b * c) === 0) hidden = true
      continue
    }
    if (name === 'matrix3d') {
      if (args.length !== 16) return { hidden: false, unverified: true }
      const [a1, b1, , , a2, b2] = args as [
        number, number, number, number, number, number, number, number,
        number, number, number, number, number, number, number, number,
      ]
      if (Math.abs(a1 * b2 - a2 * b1) === 0) hidden = true
      continue
    }
    if (NON_HIDING_TRANSFORM.test(name)) continue
    return { hidden: false, unverified: true }
  }
  if (normalized.slice(cursor).trim() !== '') return { hidden: false, unverified: true }
  return { hidden, unverified: false }
}

function resolveFontSizeDeclaration(raw: string | undefined, parentFontSize: string | undefined): string | undefined {
  if (raw === undefined) return parentFontSize
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'inherit' || normalized === 'unset' || normalized === 'revert') return parentFontSize
  if (normalized === 'initial') return 'medium'
  return raw
}

function resolveNode(node: ParsedNode, parent: WalkState, stylesheet: Stylesheet): WalkState {
  const declarations = computedVisibilityDeclarations(node, stylesheet)
  const visibility = (declarations['visibility'] ?? parent.inherited.visibility)?.toLowerCase()
  const opacity = declarations['opacity'] ?? parent.inherited.opacity
  const fill = declarations['fill'] ?? parent.inherited.fill
  const stroke = declarations['stroke'] ?? parent.inherited.stroke
  const fillOpacity = declarations['fill-opacity'] ?? parent.inherited.fillOpacity
  const fontSize = resolveFontSizeDeclaration(declarations['font-size'], parent.inherited.fontSize)
  const inherited: InheritedStyle = {
    ...(visibility === undefined ? {} : { visibility }),
    ...(opacity === undefined ? {} : { opacity }),
    ...(fill === undefined ? {} : { fill }),
    ...(stroke === undefined ? {} : { stroke }),
    ...(fillOpacity === undefined ? {} : { fillOpacity }),
    ...(fontSize === undefined ? {} : { fontSize }),
  }
  const display = declarations['display']?.toLowerCase()
  const fontState = fontSizeState(inherited.fontSize)
  const transformStateValue = transformState(declarations['transform'])
  const hardHidden = parent.hardHidden
    || NON_RENDERED_CONTAINERS.has(node.name)
    || display === 'none'
    || numericAtMostZero(inherited.opacity)
    || fontState.hidden
    || transformStateValue.hidden
  const computedFill = inherited.fill?.toLowerCase()
  const computedStroke = inherited.stroke?.toLowerCase()
  const invisibleFill = (computedFill === 'none' || computedFill === 'transparent')
    && (computedStroke === undefined || computedStroke === 'none' || computedStroke === 'transparent')
  const visible = !hardHidden
    && inherited.visibility !== 'hidden'
    && inherited.visibility !== 'collapse'
    && !invisibleFill
    && !numericAtMostZero(inherited.fillOpacity)
  return {
    inherited,
    hardHidden,
    visible,
    unverified: parent.unverified || fontState.unverified || transformStateValue.unverified,
  }
}

function normalizeText(raw: string): string {
  return raw.replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
}

type Collector = {
  raw: string
  visible: string
  unverified: boolean
}

function walkElement(
  node: ParsedNode,
  parent: WalkState,
  ancestors: readonly SvgAttributeMap[],
  stylesheet: Stylesheet,
  styleUnverified: boolean,
  texts: SvgScannedText[],
  collector?: Collector,
): void {
  const state = resolveNode(node, parent, stylesheet)
  if (collector !== undefined || node.name === 'text') {
    const active = collector ?? { raw: '', visible: '', unverified: state.unverified }
    if (collector !== undefined) active.unverified ||= state.unverified
    for (const child of node.children) {
      if (typeof child === 'string') {
        active.raw += child
        if (state.visible) active.visible += child
      } else {
        walkElement(child, state, [...ancestors, node.attributes], stylesheet, styleUnverified, texts, active)
      }
    }
    if (collector === undefined) {
      const rawText = normalizeText(active.raw)
      const visibleText = normalizeText(active.visible)
      const hidden = rawText !== '' && visibleText === ''
      const partiallyHidden = rawText !== '' && visibleText !== '' && visibleText !== rawText
      texts.push({
        attributes: node.attributes,
        ancestors,
        rawText,
        visibleText,
        hidden,
        partiallyHidden,
        visibilityUnverified: styleUnverified || active.unverified,
      })
    }
    return
  }
  for (const child of node.children) {
    if (typeof child === 'string') continue
    walkElement(child, state, [...ancestors, node.attributes], stylesheet, styleUnverified, texts)
  }
}

/**
 * 扫描 SVG 中每个 `<text>` 的可见文本与可见性依据。
 * @param svg - 原始 SVG 文本。
 * @returns 文档顺序的文本扫描结果，以及是否遇到无法解析的样式规则。
 */
export function scanSvgVisibleTexts(svg: string): SvgTextScanResult {
  const cleaned = svg
    .replace(COMMENT, '')
    .replace(PROCESSING_INSTRUCTION, '')
    .replace(DOCTYPE, '')
  const extracted = extractStyles(cleaned)
  const stylesheet = parseStylesheet(extracted.css)
  const styleUnverified = stylesheet.unverified
  const root = parseTree(extracted.markup)
  const texts: SvgScannedText[] = []
  const initial: WalkState = { inherited: {}, hardHidden: false, visible: true, unverified: false }
  for (const child of root.children) {
    if (typeof child === 'string') continue
    walkElement(child, initial, [], stylesheet, styleUnverified, texts)
  }
  return { texts, styleUnverified }
}
