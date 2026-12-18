/**
 * amendment-basis 的规范化与字符级差异定位。
 *
 * 规范化去掉空白、标点与权利要求连接词；字符级 LCS（超长文本退回线性前缀
 * 匹配）找出修改后相对原权项新增的连续片段；再剥离虚词并检索原申请文件，
 * 判定片段是否构成修改依据缺口。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/amendment-basis-diff
 */

/** 连续匹配时单次尝试的最大长度；技术特征片段通常远短于此。 */
const MAX_MATCH_LENGTH = 24

/** 权利要求中不承载技术特征的连接词；规范化时去除，避免制造假新增片段。 */
const CLAIM_BOILERPLATE = /其特征在于|其特征是|所述/gu

/** 新增片段两端可剥离的虚词；剥离后为空即忽略。 */
const FUNCTION_CHARS = new Set('的了和与及或在中上下内外前后所其该一种为是有无等地得之并且则而就都也把被将对于由从到以还'.split(''))

/** 字符级差异的最大对照长度乘积；超过后退回线性前缀匹配，避免长文本占满内存。 */
const MAX_DIFF_CELLS = 4_000_000

/** 修改后文本中新增的连续片段及其起始下标。 */
export type AddedSpan = {
  /** 片段文本。 */
  text: string
  /** 片段首个字符在规范化修改文本中的下标。 */
  start: number
}

/**
 * 规范化文本：去空白、标点与权利要求连接词，统一小写。
 * @param text - 原始文本。
 * @returns 只保留字符与数字的规范化文本。
 */
export function normalize(text: string): string {
  return text
    .replace(/^根据权利要求\s*\d+(?:\s*或\s*\d+)*\s*所述的?/u, '')
    .replace(CLAIM_BOILERPLATE, '')
    .replace(/^一种/u, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase()
}

/**
 * 找出修改文本中相对原文新增的连续片段。
 *
 * 优先用字符级最长公共子序列（LCS）做差异：只有修改稿中插入的连续字符才算
 * 新增，替换与保留的部分不误报。LCS 表按对照长度的乘积设上限，超长文本退回
 * 线性前缀匹配（更保守，可能多报）。
 * @param amended - 规范化后的修改文本。
 * @param source - 规范化后的对照文本。
 * @returns 新增连续片段及其起点，按出现顺序。
 */
export function addedSpans(amended: string, source: string): AddedSpan[] {
  if (amended.length === 0 || source.length === 0) {
    return amended.length > 0 ? [{ text: amended, start: 0 }] : []
  }
  if ((amended.length + 1) * (source.length + 1) > MAX_DIFF_CELLS) {
    return prefixAddedSpans(amended, source)
  }

  const width = amended.length + 1
  const cells = new Uint16Array((source.length + 1) * width)
  // 下标全部落在已分配的 (source.length + 1) × width 表内。
  const cellAt = (index: number): number => Number(cells[index])
  for (let i = source.length - 1; i >= 0; i -= 1) {
    const rowBase = i * width
    const nextBase = rowBase + width
    for (let j = amended.length - 1; j >= 0; j -= 1) {
      cells[rowBase + j] = source.charCodeAt(i) === amended.charCodeAt(j)
        ? cellAt(nextBase + j + 1) + 1
        : Math.max(cellAt(nextBase + j), cellAt(rowBase + j + 1))
    }
  }

  const spans: AddedSpan[] = []
  let current = ''
  let currentStart = 0
  let i = 0
  let j = 0
  while (j < amended.length) {
    if (i < source.length && source.charCodeAt(i) === amended.charCodeAt(j)) {
      if (current.length > 0) {
        spans.push({ text: current, start: currentStart })
        current = ''
      }
      i += 1
      j += 1
      continue
    }
    if (i < source.length && cellAt((i + 1) * width + j) >= cellAt(i * width + j + 1)) {
      i += 1
      continue
    }
    if (current.length === 0) currentStart = j
    current += amended.charAt(j)
    j += 1
  }
  if (current.length > 0) spans.push({ text: current, start: currentStart })
  return spans
}

/**
 * 线性前缀匹配：LCS 超限时的保守兜底。
 * @param amended - 规范化后的修改文本。
 * @param source - 规范化后的对照文本。
 * @returns 原文中不存在的连续片段及其起点。
 */
function prefixAddedSpans(amended: string, source: string): AddedSpan[] {
  const spans: AddedSpan[] = []
  let current = ''
  let currentStart = 0
  let index = 0
  while (index < amended.length) {
    let matched = 0
    const maxLength = Math.min(MAX_MATCH_LENGTH, amended.length - index)
    for (let length = maxLength; length >= 2; length -= 1) {
      if (source.includes(amended.slice(index, index + length))) {
        matched = length
        break
      }
    }
    if (matched > 0) {
      if (current.length > 0) {
        spans.push({ text: current, start: currentStart })
        current = ''
      }
      index += matched
      continue
    }
    if (current.length === 0) currentStart = index
    current += amended.charAt(index)
    index += 1
  }
  if (current.length > 0) spans.push({ text: current, start: currentStart })
  return spans
}

/**
 * 剥离片段两端的虚词。
 * @param span - 新增片段。
 * @returns 去掉首尾虚词后的片段。
 */
function trimFunctionEdges(span: string): string {
  let start = 0
  let end = span.length
  while (start < end && FUNCTION_CHARS.has(span.charAt(start))) start += 1
  while (end > start && FUNCTION_CHARS.has(span.charAt(end - 1))) end -= 1
  return span.slice(start, end)
}

/**
 * 判断新增片段是否构成待复核的修改依据缺口。
 *
 * 多字片段按整段检索。单字片段（例如插入的 `不`）只在该字连同相邻上下文都见于
 * 原申请文件时才算已记载：单个 `不` 几乎在任何说明书中都出现过，按单字命中会把
 * 反转限定方向的修改静默放行。
 * @param span - 相对原权项新增的片段及其起点。
 * @param amended - 规范化后的修改文本。
 * @param basis - 规范化后的原申请文件全文。
 * @returns 缺口片段；已记载或仅由虚词组成时返回 undefined。
 */
export function findBasisGap(span: AddedSpan, amended: string, basis: string): string | undefined {
  const trimmed = trimFunctionEdges(span.text)
  if (trimmed.length === 0) return undefined
  if (trimmed.length > 1) return basis.includes(trimmed) ? undefined : trimmed
  const start = span.start + span.text.indexOf(trimmed)
  const context = amended.slice(Math.max(0, start - 1), start + 2)
  return basis.includes(context) ? undefined : trimmed
}
