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
 * 规范化文本：去空白、非语义标点与权利要求连接词；保留数字内部的语义符号
 * （小数点、正负号、范围符、百分号、温度符号、单位斜线等），避免 7.5 与 75
 * 被读成同一串字符。
 * @param text - 原始文本。
 * @returns 保留字母、数字及其语义符号的规范化文本。
 */
export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/^根据权利要求\s*\d+(?:\s*或\s*\d+)*\s*所述的?/u, '')
    .replace(CLAIM_BOILERPLATE, '')
    .replace(/^一种/u, '')
    .replace(/−/gu, '-')
    .replace(/\s+/gu, '')
    .replace(/[^\p{L}\p{N}.+\-%‰°℃/±≤≥<>~]/gu, '')
    .toLowerCase()
}

/** One atomic comparison token with its start offset in the normalized text. */
type ComparisonToken = { readonly text: string; readonly start: number }

/**
 * Split normalized text into atomic numeric/unit tokens and single characters so
 * numeric punctuation cannot be skipped by character-level matching.
 * @param text - Normalized text.
 * @returns Tokens in source order with their character offsets.
 */
function comparisonTokens(text: string): ComparisonToken[] {
  const tokens: ComparisonToken[] = []
  const numeric = /[+-]?\d+(?:\.\d+)?(?:[%‰°℃]|(?:[A-Za-zµμ]+(?:\/[A-Za-zµμ]+)*))?/gu
  let cursor = 0
  const pushChars = (slice: string, offset: number): void => {
    let position = offset
    for (const ch of slice) {
      tokens.push({ text: ch, start: position })
      position += ch.length
    }
  }
  for (const match of text.matchAll(numeric)) {
    const index = match.index
    pushChars(text.slice(cursor, index), cursor)
    tokens.push({ text: match[0], start: index })
    cursor = index + match[0].length
  }
  pushChars(text.slice(cursor), cursor)
  return tokens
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
  const amendedTokens = comparisonTokens(amended)
  const sourceTokens = comparisonTokens(source)
  if ((amendedTokens.length + 1) * (sourceTokens.length + 1) > MAX_DIFF_CELLS) {
    return prefixAddedSpans(amendedTokens, sourceTokens)
  }

  const width = amendedTokens.length + 1
  const cells = new Uint32Array((sourceTokens.length + 1) * width)
  // 下标全部落在已分配的 (sourceTokens.length + 1) × width 表内。
  const cellAt = (index: number): number => cells[index] as number
  for (let i = sourceTokens.length - 1; i >= 0; i -= 1) {
    const rowBase = i * width
    const nextBase = rowBase + width
    for (let j = amendedTokens.length - 1; j >= 0; j -= 1) {
      cells[rowBase + j] = sourceTokens[i]?.text === amendedTokens[j]?.text
        ? cellAt(nextBase + j + 1) + 1
        : Math.max(cellAt(nextBase + j), cellAt(rowBase + j + 1))
    }
  }

  const spans: AddedSpan[] = []
  let current = ''
  let currentStart = 0
  let i = 0
  let j = 0
  while (j < amendedTokens.length) {
    const amendedToken = amendedTokens[j] as ComparisonToken
    if (i < sourceTokens.length && sourceTokens[i]?.text === amendedToken.text) {
      if (current.length > 0) {
        spans.push({ text: current, start: currentStart })
        current = ''
      }
      i += 1
      j += 1
      continue
    }
    if (i < sourceTokens.length && cellAt((i + 1) * width + j) >= cellAt(i * width + j + 1)) {
      i += 1
      continue
    }
    if (current.length === 0) currentStart = amendedToken.start
    current += amendedToken.text
    j += 1
  }
  if (current.length > 0) spans.push({ text: current, start: currentStart })
  return spans
}

/**
 * Linear token matching fallback when the LCS table exceeds its budget.
 * @param amendedTokens - Tokens of the amended text.
 * @param sourceTokens - Tokens of the source text.
 * @returns Added token spans and their character offsets.
 */
function prefixAddedSpans(
  amendedTokens: readonly ComparisonToken[],
  sourceTokens: readonly ComparisonToken[],
): AddedSpan[] {
  const spans: AddedSpan[] = []
  const sourceKey = `\u0000${sourceTokens.map(token => token.text).join('\u0000')}\u0000`
  let current = ''
  let currentStart = 0
  let index = 0
  while (index < amendedTokens.length) {
    let matched = 0
    const maxLength = Math.min(MAX_MATCH_LENGTH, amendedTokens.length - index)
    for (let length = maxLength; length >= 1; length -= 1) {
      const key = `\u0000${amendedTokens.slice(index, index + length).map(token => token.text).join('\u0000')}\u0000`
      if (sourceKey.includes(key)) {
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
    const token = amendedTokens[index] as ComparisonToken
    if (current.length === 0) currentStart = token.start
    current += token.text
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
  if (trimmed.length > 1) return containsTokenSequence(basis, trimmed) ? undefined : trimmed
  const start = span.start + span.text.indexOf(trimmed)
  const context = amended.slice(Math.max(0, start - 1), start + 2)
  return basis.includes(context) ? undefined : trimmed
}

/**
 * Find a token sequence at token boundaries so `5%` does not match inside the
 * different numeric token `0.5%`.
 * @param basis - Normalized source text.
 * @param needle - Added normalized span.
 * @returns True when the span's tokens occur contiguously in the basis tokens.
 */
function containsTokenSequence(basis: string, needle: string): boolean {
  const haystack = comparisonTokens(basis).map(token => token.text)
  const wanted = comparisonTokens(needle).map(token => token.text)
  if (wanted.length === 0 || wanted.length > haystack.length) return false
  for (let start = 0; start <= haystack.length - wanted.length; start += 1) {
    if (wanted.every((token, offset) => haystack[start + offset] === token)) return true
  }
  return false
}
