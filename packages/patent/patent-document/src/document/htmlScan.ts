/**
 * 模板 HTML 的标签与可见文本扫描工具。模板是随包分发的受控良构 HTML，引擎因此以字符串
 * 扫描代替 DOM 依赖；本模块是渲染、编号与合规检查共用的唯一实现。
 * @module @deepseek-ai/dsh-patent-document/document/htmlScan
 */

/** HTML void 元素（无闭合标签），标签配平扫描时跳过。 */
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/**
 * 标签 token 正则：注释与 `script`/`style` 各作为一个 token（其中的 `<p>`、`</div>` 是
 * 文本，不是结构），普通标签用命名组 `name` 取标签名。每次调用返回新实例：`g` 正则带
 * 可变的 `lastIndex`，共用会在嵌套扫描间互相干扰。
 * @returns 新的标签扫描正则。
 */
export function createTagPattern(): RegExp {
  return /<!--[\s\S]*?-->|<(?<opaque>script|style)\b[^>]*>[\s\S]*?<\/\k<opaque>\s*>|<\/?(?<name>[A-Z][^\W_]*)\b[^>]*>/gi
}

/**
 * 从开标签结束位置向后扫描，找到与之配对的闭合标签起始下标。
 * 用全标签深度计数处理嵌套内容（模板为受控的良构 HTML）；注释与 `script`/`style`
 * 整体跳过，其中的标签文本不参与配平。
 * @param html - HTML 文本。
 * @param openEnd - 开标签结束位置。
 * @returns 配对闭合标签起始下标，未找到时 undefined。
 */
export function findMatchingCloseTag(html: string, openEnd: number): number | undefined {
  const tagRe = createTagPattern()
  tagRe.lastIndex = openEnd
  let depth = 1
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(html)) !== null) {
    const name = match.groups?.name
    // 注释与 script/style 整体不是结构，token 里没有标签名。
    if (name === undefined) continue
    if (match[0].startsWith('</')) {
      depth -= 1
      if (depth === 0) return match.index
    } else {
      if (VOID_TAGS.has(name.toLowerCase()) || /\/>$/.test(match[0])) continue
      depth += 1
    }
  }
  return undefined
}

/**
 * 去掉标签取元素的可见文本，空白折叠为单空格并修剪。
 * @param html - HTML 片段。
 * @returns 可见文本。
 */
export function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
}

/**
 * 行首缩进起点：从 `index` 向前跳过空格与制表符。
 * @param html - HTML 文本。
 * @param index - 行内元素的起始下标。
 * @returns 缩进起点。
 */
export function indentStartOf(html: string, index: number): number {
  let start = index
  while (start > 0 && (html[start - 1] === ' ' || html[start - 1] === '\t')) start -= 1
  return start
}
