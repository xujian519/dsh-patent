/**
 * 成文图号证据检查：只认图内可见的图号文本，或落版页写入的 `data-dsh-caption`。
 *
 * `.docx` 里的附图是位图，验收引擎看不到图内文字；成文前必须在这张 SVG 上核验
 * 图号。检查刻意不看注释与 `defs`/`symbol`/`clipPath`/`mask`：它们不进渲染结果，
 * 藏在里面的「图N」不算证据。`patent-filing` 不依赖 `patent-tools`，这里只保留
 * 门禁需要的最小解析，不复用渲染复核的扫描器。
 * @module @deepseek-ai/dsh-patent-filing/filing/svg-caption
 */

/** XML 注释；注释里的图号不参与渲染，先整段去掉。 */
const COMMENT = /<!--[\s\S]*?-->/g

/** 不参与渲染的定义块；块内文本不在图面上出现。 */
const NON_VISIBLE_BLOCK = /<(defs|symbol|clipPath|mask)\b[^>]*>[\s\S]*?<\/\1\s*>/gi

/** 开启标签抓取：后续用属性与内容判角色。 */
const TEXT_ELEMENT = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi
const METADATA_ELEMENT = /<metadata\b([^>]*)>/gi

/** 属性值匹配（双引号或单引号）；非全局，逐次调用互不影响。 */
const ROLE_ATTRIBUTE = /\bdata-dsh-role\s*=\s*(["'])([^"']*)\1/i
const CAPTION_ATTRIBUTE = /\bdata-dsh-caption\s*=\s*(["'])([^"']*)\1/i

/**
 * 捕获组文本；分组由调用方正则的必选分组保证存在。
 * @param match - 正则匹配结果。
 * @param index - 捕获组序号。
 * @returns 捕获组文本。
 */
function group(match: RegExpMatchArray, index: number): string {
  /* v8 ignore next -- 捕获组由调用方正则的必选分组保证存在。 */
  return match[index] ?? ''
}

/**
 * 判断 SVG 是否带有图号证据。
 *
 * 证据二选一：`data-dsh-caption` 非空（落版页写入，文字转路径后仍在），或
 * `data-dsh-role` 含 `caption` 的 `<text>` 有非空文字。
 * @param svg - SVG 文本。
 * @returns 有证据时为 true。
 */
export function svgHasCaptionEvidence(svg: string): boolean {
  const visible = svg.replace(COMMENT, '').replace(NON_VISIBLE_BLOCK, '')
  for (const match of visible.matchAll(METADATA_ELEMENT)) {
    const caption = CAPTION_ATTRIBUTE.exec(group(match, 1))
    if (caption !== null && group(caption, 2).trim() !== '') return true
  }
  for (const match of visible.matchAll(TEXT_ELEMENT)) {
    const role = ROLE_ATTRIBUTE.exec(group(match, 1))
    if (role === null) continue
    if (!group(role, 2).split(/\s+/).includes('caption')) continue
    if (group(match, 2).replace(/<[^>]*>/g, '').trim() !== '') return true
  }
  return false
}
