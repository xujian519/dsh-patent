/**
 * SVG 关联属性的序列化规则。
 *
 * 总方案 §4.2 规定：能定位到单个图元时，身份直接写在既有图元上；已有
 * `<g class="node|edge">` 优先复用，不为分组而分组。`data-dsh-entity` 取 owner id，
 * 视图内图元另写 `data-dsh-view`；标号、引线与辅助文字共享
 * `data-annotation-id="<groupId>"`，annotation owner 另写与 entity 相同的
 * `data-dsh-annotation`，其它 owner 不写这两项。
 *
 * 本模块只做字符串序列化、开标签定位与属性写入/反转义，不做 XML 解析。
 * 五类 owner 的派生入口在 `geometry-owner.ts`；旧通路仍可直接构造
 * {@link SvgIdentityRecord} 的两个子集成员。
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/svg-identity
 */

/** 关联属性写入或读取失败的类别。 */
export type SvgIdentityErrorCode = 'invalid_element' | 'identity_mismatch'

/** 关联属性写入失败：目标文本不是单个 SVG 开标签。 */
export class SvgIdentityError extends Error {
  /** 失败类别。 */
  readonly code: SvgIdentityErrorCode

  constructor(code: SvgIdentityErrorCode, message: string) {
    super(message)
    this.name = 'SvgIdentityError'
    this.code = code
  }
}

/**
 * SVG 关联标识：五类图元 owner 的序列化输入。
 *
 * annotation 身份携带同组共享的 `groupId`；联合类型让「annotationId 只从 annotation
 * owner 派生」在编译期成立，其它 owner 无法携带标注属性。`view` owner 的 `viewId`
 * 由派生函数取 owner id，保证视图名等视图级图元仍写 `data-dsh-view`。
 */
export type SvgIdentity =
  | {
    /** 部件 owner。 */
    readonly kind: 'component'
    /** 部件 id。 */
    readonly id: string
    /** 所在视口；图级图元省略。 */
    readonly viewId?: string | undefined
  }
  | {
    /** 关系 owner。 */
    readonly kind: 'relation'
    /** 关系 id。 */
    readonly id: string
    /** 所在视口；图级图元省略。 */
    readonly viewId?: string | undefined
  }
  | {
    /** 视图 owner（视图名、视图级辅助线）。 */
    readonly kind: 'view'
    /** 视图 id。 */
    readonly id: string
    /** 视图级图元的视口就是 owner id；派生函数总会填写。 */
    readonly viewId?: string | undefined
  }
  | {
    /** 附图 owner（图号、图级装饰）。 */
    readonly kind: 'figure'
    /** 附图 id。 */
    readonly id: string
    /** 图级图元省略。 */
    readonly viewId?: string | undefined
  }
  | {
    /** 标注 owner（标号、引线或辅助文字）。 */
    readonly kind: 'annotation'
    /** 该标注对象自己的 id。 */
    readonly id: string
    /** 同一标号、引线与辅助文字共享的组 id。 */
    readonly groupId: string
    /** 所在视口；图级图元省略。 */
    readonly viewId?: string | undefined
  }

/**
 * 从 SVG 属性回读的图元身份。
 *
 * 属性无法区分 relation、view、figure 三类 owner，回读时非标注身份统一记为
 * component；写入仍以 {@link SvgIdentity} 的五类为准。
 */
export type SvgIdentityRecord =
  | Extract<SvgIdentity, { kind: 'component' }>
  | Extract<SvgIdentity, { kind: 'annotation' }>

/**
 * SVG 属性值转义。
 * @param value - 属性原文。
 * @returns 可安全嵌入双引号属性的文本。
 */
export function escapeXmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * SVG 属性值反转义（只覆盖 {@link escapeXmlAttribute} 写出的五项实体）。
 * @param value - 属性原文。
 * @returns 反转义后的值。
 */
export function unescapeXmlAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** 身份对应的属性名与值（annotation 身份额外给出标注两项）。 */
function identityAttributeEntries(identity: SvgIdentity): readonly (readonly [string, string])[] {
  const entries: [string, string][] = [['data-dsh-entity', identity.id]]
  if (identity.viewId !== undefined) entries.push(['data-dsh-view', identity.viewId])
  if (identity.kind === 'annotation') {
    entries.push(['data-dsh-annotation', identity.id], ['data-annotation-id', identity.groupId])
  }
  return entries
}

/**
 * 把身份序列化为 §4.2 规定的属性串。
 * @param identity - 图元身份。
 * @returns 以空格开头、可直接拼进 SVG 开标签的属性串。
 */
export function svgIdentityAttributes(identity: SvgIdentity): string {
  return identityAttributeEntries(identity)
    .map(([name, value]) => ` ${name}="${escapeXmlAttribute(value)}"`)
    .join('')
}

/**
 * 把身份写入既有 SVG 开标签；已有 `data-dsh-entity` 的元素整组保留，重复调用
 * 不重复写入。
 *
 * 已有 entity 视为权威身份：不再追加标注两项，避免 `data-dsh-annotation` 与
 * entity 不一致。属性追加在开标签最后一枚属性之后、`/>` 的斜杠之前，因此不会
 * 新增 `<g>` 包装。
 * @param element - 单个元素或以其开标签开头的片段。
 * @param identity - 要写入的图元身份。
 * @returns 写入缺失属性后的文本。
 * @throws SvgIdentityError 目标不以 SVG 开标签开始时。
 */
export function withSvgIdentity(element: string, identity: SvgIdentity): string {
  const end = svgOpenTagEnd(element)
  if (end === undefined) {
    throw new SvgIdentityError('invalid_element', '关联属性只能写入以 SVG 开标签开头的元素')
  }
  const head = element.slice(0, end)
  const close = /\/\s*$/.exec(head)
  const attributesEnd = close === null ? head.length : close.index
  const tag = head.slice(0, attributesEnd)
  if (hasAttribute(tag, 'data-dsh-entity')) return element
  let updated = tag
  for (const [name, value] of identityAttributeEntries(identity)) {
    updated += ` ${name}="${escapeXmlAttribute(value)}"`
  }
  return updated + head.slice(attributesEnd) + element.slice(end)
}

/**
 * 开标签结束符位置（`>` 的下标）。
 * 跳过引号内的 `>`；拒绝结束标签、注释、声明与处理指令。
 * @param element - 元素文本。
 * @returns `>` 的位置；不是开标签时 undefined。
 */
export function svgOpenTagEnd(element: string): number | undefined {
  if (!/^<[A-Za-z_]/.test(element)) return undefined
  let quote: '"' | "'" | undefined
  for (let index = 1; index < element.length; index += 1) {
    const char = element[index]
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '>') return index
  }
  return undefined
}

/**
 * 开标签片段是否已带指定属性。
 * @param tag - `>` 之前的开标签文本。
 * @param name - 属性名。
 * @returns 已存在时 true。
 */
function hasAttribute(tag: string, name: string): boolean {
  return new RegExp(`(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`).test(tag)
}

/** 关联标识新增的属性名；剥离基线等价时只移除这些。 */
const IDENTITY_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set([
  'data-dsh-entity',
  'data-dsh-view',
  'data-dsh-annotation',
  'data-dsh-role',
  'data-annotation-id',
])

/**
 * 剥离 SVG 中的关联标识新增内容，还原旧通路字节。
 *
 * 只移除 {@link IDENTITY_ATTRIBUTE_NAMES} 中的属性，以及因此失去全部属性的
 * `<g>` 包装（单元素不包组是硬要求，出现这种组说明包装只为承载身份）。
 * 其它属性和既有结构原样保留，用于 baseline corpus 的逐字节等价比较。
 * @param svg - 含或不含关联标识的 SVG 文本。
 * @returns 移除新增属性与身份专用包装后的文本。
 */
export function stripSvgIdentityAdditions(svg: string): string {
  return unwrapIdentityOnlyGroups(stripIdentityAttributes(svg))
}

/**
 * 从全部开标签移除关联标识属性。
 * @param svg - SVG 文本。
 * @returns 移除属性后的文本。
 */
function stripIdentityAttributes(svg: string): string {
  let result = ''
  let index = 0
  while (index < svg.length) {
    const open = svg.indexOf('<', index)
    if (open === -1) {
      result += svg.slice(index)
      break
    }
    result += svg.slice(index, open)
    if (!/^<[A-Za-z_]/.test(svg.slice(open, open + 2))) {
      result += '<'
      index = open + 1
      continue
    }
    const end = svgOpenTagEnd(svg.slice(open))
    if (end === undefined) {
      result += svg.slice(open)
      break
    }
    result += stripTagIdentityAttributes(svg.slice(open, open + end + 1))
    index = open + end + 1
  }
  return result
}

/**
 * 移除单个开标签中的关联标识属性。
 * @param tag - 完整的开标签文本（含 `>` 或 `/>`）。
 * @returns 移除属性后的开标签。
 */
function stripTagIdentityAttributes(tag: string): string {
  const closeLength = tag.endsWith('/>') ? 2 : 1
  const contentEnd = tag.length - closeLength
  let index = 1
  while (index < contentEnd && !/[\s/>]/.test(tag.charAt(index))) index += 1
  let result = tag.slice(0, index)
  while (index < contentEnd) {
    const whitespaceStart = index
    while (index < contentEnd && /\s/.test(tag.charAt(index))) index += 1
    if (index >= contentEnd) {
      result += tag.slice(whitespaceStart, index)
      break
    }
    const nameStart = index
    while (index < contentEnd && !/[\s=/>]/.test(tag.charAt(index))) index += 1
    const nameEnd = index
    const name = tag.slice(nameStart, index)
    while (index < contentEnd && /\s/.test(tag.charAt(index))) index += 1
    if (tag[index] !== '=') {
      result += tag.slice(whitespaceStart, nameEnd)
      index = nameEnd
      continue
    }
    index += 1
    while (index < contentEnd && /\s/.test(tag.charAt(index))) index += 1
    const quote = tag[index]
    if (quote === '"' || quote === "'") {
      index += 1
      while (index < contentEnd && tag[index] !== quote) index += 1
      index += 1
    } else {
      while (index < contentEnd && !/[\s/>]/.test(tag.charAt(index))) index += 1
    }
    if (!IDENTITY_ATTRIBUTE_NAMES.has(name)) result += tag.slice(whitespaceStart, index)
  }
  return result + tag.slice(contentEnd)
}

/**
 * 移除只为承载身份而新增的 `<g>` 包装，保留其内容。
 * @param svg - 已移除关联标识属性的 SVG 文本。
 * @returns 展开身份专用包装后的文本。
 */
function unwrapIdentityOnlyGroups(svg: string): string {
  let result = svg
  for (;;) {
    const match = /<g\s*>/.exec(result)
    if (match === null) return result
    const contentStart = match.index + match[0].length
    const close = matchingGroupClose(result, contentStart)
    if (close === undefined) return result
    result = result.slice(0, match.index) + result.slice(contentStart, close) + result.slice(close + '</g>'.length)
  }
}

/**
 * 找到与已打开 `<g>` 配对的结束标签位置。
 * @param text - SVG 文本。
 * @param from - 已打开组的正文起点。
 * @returns 配对 `</g>` 的起点；文本不完整时 undefined。
 */
function matchingGroupClose(text: string, from: number): number | undefined {
  let depth = 1
  let index = from
  while (index < text.length) {
    const open = text.indexOf('<', index)
    if (open === -1) return undefined
    if (/^<\/g\s*>/.test(text.slice(open, open + 5))) {
      depth -= 1
      if (depth === 0) return open
      index = open + 1
      continue
    }
    const end = svgOpenTagEnd(text.slice(open))
    if (end !== undefined && /^<g[\s/>]/.test(text.slice(open, open + 3)) && text[open + end - 1] !== '/') {
      depth += 1
    }
    index = end === undefined ? open + 1 : open + end + 1
  }
  return undefined
}
