/**
 * src/draft/raw-markup — 草案正文原始标记检测。
 *
 * 受控草案的文本字段按纯文本契约落版：HTML 与 DOCX 通道都不解析 LaTeX、Markdown
 * 或 HTML 标记，直接把源码写进正文。聊天预览用 KaTeX 渲染 `$…$`，模型因此容易把
 * 公式源码交给草案；本模块在草案校验边界识别这些标记并给出纯文本改法。
 * @module @deepseek-ai/dsh-patent-core/draft/raw-markup
 */

/** 检测到的原始标记类别。 */
export type RawMarkupKind = 'latex-delimiter' | 'latex-command' | 'script-markup' | 'markdown' | 'html-tag'

/** 一处原始标记命中。 */
export interface RawMarkupFinding {
  /** 命中类别。 */
  readonly kind: RawMarkupKind
  /** 命中的原始片段（空白折叠并截短）。 */
  readonly excerpt: string
  /** 命中片段在输入文本中的起始下标。 */
  readonly index: number
  /** 不会渲染的原因说明。 */
  readonly reason: string
  /** 可执行的纯文本改法。 */
  readonly suggestion: string
}

/** 原始标记检测选项。 */
export interface RawMarkupOptions {
  /** 是否放行 Markdown 语法（标题行与强调/代码/删除线，说明书全文输入自带 Markdown 时用）；缺省不放行。 */
  readonly allowMarkdown?: boolean
}

interface Detector {
  readonly kind: RawMarkupKind
  readonly pattern: RegExp
  readonly reason: string
  readonly suggestion: string
}

const MARKDOWN_HEADING = /^[ \t]{0,3}#{1,6}[ \t]+\S/mu

const INLINE_MARKDOWN = /\*\*[^*\n]+\*\*|`[^`\n]+`|~~[^~\n]+~~/u

const SCRIPT_BRACES = /[_^]\{[^{}\n]*\}/u

const SCRIPT_CARET = /[\p{L}\p{N})\]]\^[+-]?[\p{L}\p{N}({\[]/u

const SCRIPT_UNDERSCORE = /[\p{L}\p{N})\]]_[\p{L}\p{N}({\[]/gu

const SCRIPT_REASON = '含 `_`/`^` 上下标标记'
const SCRIPT_SUGGESTION = '改用 Unicode 上下标字符（如 R₀、m²）或文字表述（如「第i次观测的温度Ti」），不使用 `_`/`^` 记法'

interface MarkupMatch {
  readonly index: number
  readonly excerpt: string
}

/**
 * 查找 `_`/`^` 上下标标记。
 * 下划线同时出现在 snake_case 标识符里（如 `technical_field`），所以只把短下标当公式标记：
 * 花括号形式、数字下标、单字母下标，或含大写字母的短变量名（如 `RH_ref`、`Q10^`）；
 * 全大写多字母标识符（如 `API_KEY`、`UTF_8`）按标识符放行。
 * @param text - 待检查的文本。
 * @returns 最早命中；没有时 undefined。
 */
function findScriptMarkup(text: string): MarkupMatch | undefined {
  let best: MarkupMatch | undefined
  const consider = (match: MarkupMatch): void => {
    if (best === undefined || match.index < best.index) best = match
  }
  const braces = SCRIPT_BRACES.exec(text)
  if (braces !== null) consider({ index: braces.index, excerpt: braces[0] })
  const caret = SCRIPT_CARET.exec(text)
  if (caret !== null) consider({ index: caret.index, excerpt: caret[0] })
  SCRIPT_UNDERSCORE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SCRIPT_UNDERSCORE.exec(text)) !== null) {
    const underscore = match.index + match[0].indexOf('_')
    const following = text.charAt(underscore + 1)
    let baseStart = underscore
    while (baseStart > 0 && /[\p{L}\p{N}]/u.test(text.charAt(baseStart - 1))) baseStart -= 1
    const base = text.slice(baseStart, underscore)
    const followingToken = /^[\p{L}\p{N}]+/u.exec(text.slice(underscore + 1))?.[0] ?? ''
    const uppercaseIdentifier = base.length > 1 && /^\p{Lu}+$/u.test(base)
      && (/^\p{N}/u.test(followingToken) || /^\p{Lu}+$/u.test(followingToken))
    if (uppercaseIdentifier) continue
    const numericSubscript = /^\p{N}/u.test(following)
    const letterSubscript = /^\p{L}/u.test(following)
      && (base.length === 1 || (base.length <= 4 && /\p{Lu}/u.test(base)))
    if (following === '{' || numericSubscript || letterSubscript) {
      consider({ index: match.index, excerpt: match[0] })
      break
    }
  }
  return best
}

const DETECTORS: readonly Detector[] = [
  {
    kind: 'latex-delimiter',
    pattern: /\$\$[^$\n]+\$\$|\$[^$\n]+\$|\\\(|\\\)|\\\[|\\\]/u,
    reason: '含公式定界符（$…$、$$…$$、\\(…\\) 或 \\[…\\]）',
    suggestion: '删去定界符，按纯文本书写公式：常用符号用 Unicode（Σ、Δ、×、≤），不使用 LaTeX 语法',
  },
  {
    kind: 'latex-command',
    pattern: /\\[A-Za-z]+/u,
    reason: '含 LaTeX 反斜杠命令',
    suggestion: '改写为普通文字或 Unicode 符号（如 Σ、Δ、×、≤），不使用 \\frac、\\sum 等命令',
  },
  {
    kind: 'markdown',
    pattern: INLINE_MARKDOWN,
    reason: '含 Markdown 强调、代码或删除线标记',
    suggestion: '删去 `**`、反引号或 `~~` 标记，按纯文本书写',
  },
  {
    kind: 'html-tag',
    pattern: /<\/?(?:sub|sup|b|i|u|em|strong|span|div|p|br|table|thead|tbody|tr|td|th|font)\b[^>\n]*>/iu,
    reason: '含 HTML 标签',
    suggestion: '删去 HTML 标签，按纯文本书写',
  },
]

function clipExcerpt(match: string): string {
  const compact = match.replace(/\s+/gu, ' ').trim()
  return compact.length > 40 ? `${compact.slice(0, 40)}…` : compact
}

/**
 * 查找文本中最早出现的一处原始标记。
 * @param text - 待检查的文本。
 * @param options - 检测选项（是否放行 Markdown 语法）。
 * @returns 最早命中；没有原始标记时 undefined。
 */
export function findRawMarkup(text: string, options: RawMarkupOptions = {}): RawMarkupFinding | undefined {
  let best: RawMarkupFinding | undefined
  for (const detector of DETECTORS) {
    if (options.allowMarkdown === true && detector.kind === 'markdown') continue
    const match = detector.pattern.exec(text)
    if (match === null) continue
    if (best !== undefined && best.index <= match.index) continue
    best = {
      kind: detector.kind,
      excerpt: clipExcerpt(match[0]),
      index: match.index,
      reason: detector.reason,
      suggestion: detector.suggestion,
    }
  }
  const script = findScriptMarkup(text)
  if (script !== undefined && (best === undefined || script.index < best.index)) {
    best = {
      kind: 'script-markup',
      excerpt: clipExcerpt(script.excerpt),
      index: script.index,
      reason: SCRIPT_REASON,
      suggestion: SCRIPT_SUGGESTION,
    }
  }
  if (options.allowMarkdown !== true) {
    const heading = MARKDOWN_HEADING.exec(text)
    if (heading !== null && (best === undefined || heading.index < best.index)) {
      best = {
        kind: 'markdown',
        excerpt: clipExcerpt(heading[0]),
        index: heading.index,
        reason: '含 Markdown 标题标记',
        suggestion: '删去行首 `#` 标题标记，按纯文本书写（章节标题由结构字段生成）',
      }
    }
  }
  return best
}
