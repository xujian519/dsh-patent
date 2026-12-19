/**
 * 逐条证据的来源完整性复核。
 *
 * 复核四个确定性事实：`sourceContent` 可重读、重算摘要同时与
 * `sourceContent.sha256` 和 `documentDigest` 一致、`quote` 在来源中逐字存在、
 * `paragraph` 或 `locator` 可定位。它不判断原文是否支持所挂对象；那是语义审批
 * （`semanticSupport`）的独立结论。
 *
 * 没有读取器时只记录 `not_assessed`：只有摘要而没有可重读内容的证据不足以
 * 证明来源完整，也不能据此判失败。读取器提供后，缺件、摘要不符、片段缺失与
 * 定位失败都记 `failed`。
 * @module @deepseek-ai/dsh-patent-tools/figure/evidence/source-integrity
 */

import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { EvidenceRef, SourceContentRef } from '@deepseek-ai/dsh-patent-core'

/**
 * 按 `sourceContent` 重读来源正文。
 *
 * 返回 `undefined` 表示声明的内容不存在；没有能力读取某类来源时不提供读取器，
 * 而不是让读取器返回 `undefined`。读取器的 I/O 错误向上传播，不在这里折算成
 * 来源缺失。
 */
export type SourceContentReader = (source: SourceContentRef) => string | undefined

/** 来源完整性的失败类别。 */
export type SourceIntegrityFindingCode =
  | 'reader-absent'
  | 'content-unreadable'
  | 'content-digest-mismatch'
  | 'document-digest-mismatch'
  | 'quote-missing'
  | 'paragraph-unresolved'
  | 'quote-outside-paragraph'
  | 'locator-unresolved'

/** 一条来源完整性诊断。 */
export type SourceIntegrityFinding = {
  readonly code: SourceIntegrityFindingCode
  readonly message: string
}

/** 一条证据的来源完整性结论。 */
export type SourceIntegrityReport = {
  /** 四态中的就绪三态；此处没有 `not_applicable`。 */
  readonly sourceIntegrity: 'passed' | 'failed' | 'not_assessed'
  readonly findings: readonly SourceIntegrityFinding[]
  /** 重读内容的重算摘要；未读到内容时省略。 */
  readonly contentDigest?: string
}

/** 段落定位的括号编号形式，如 `[0012]`。 */
const BRACKET_PARAGRAPH = /^\[[^\[\]\s]+\]$/u

/** 行首括号编号，如 `[0012] 一种装置`。 */
const BRACKET_LINE = /^\[[^\[\]\s]+\]/u

/** 节内块序号。 */
const PARAGRAPH_INDEX = /^[1-9]\d*$/u

/**
 * 复核一条证据的来源完整性。
 * @param evidence - 待复核的逐对象证据。
 * @param read - 重读来源正文的读取器；省略时来源完整性为 `not_assessed`。
 * @returns 完整性结论与诊断；读到内容时附带重算摘要。
 */
export function verifyEvidenceSource(evidence: EvidenceRef, read?: SourceContentReader): SourceIntegrityReport {
  if (read === undefined) {
    return {
      sourceIntegrity: 'not_assessed',
      findings: [{
        code: 'reader-absent',
        message: `证据来源 ${evidence.sourceContent.ref} 只有摘要与引用；未提供来源读取器，来源完整性尚未评估`,
      }],
    }
  }
  const content = read(evidence.sourceContent)
  if (content === undefined) {
    return {
      sourceIntegrity: 'failed',
      findings: [{
        code: 'content-unreadable',
        message: `无法按 ${evidence.sourceContent.ref} 重读来源；来源完整性不能成立`,
      }],
    }
  }
  const contentDigest = sha256Hex(content)
  const findings: SourceIntegrityFinding[] = []
  if (contentDigest !== evidence.sourceContent.sha256) {
    findings.push({
      code: 'content-digest-mismatch',
      message: `重读内容的摘要 ${contentDigest} 与 sourceContent.sha256 ${evidence.sourceContent.sha256} 不符`,
    })
  }
  if (contentDigest !== evidence.documentDigest) {
    findings.push({
      code: 'document-digest-mismatch',
      message: `重读内容的摘要 ${contentDigest} 与 documentDigest ${evidence.documentDigest} 不符`,
    })
  }
  const hasQuote = evidence.quote.trim() !== ''
  if (!hasQuote) {
    findings.push({ code: 'quote-missing', message: '证据缺少原文片段 quote，无法逐字核对' })
  } else if (!content.includes(evidence.quote)) {
    findings.push({ code: 'quote-missing', message: `原文片段「${evidence.quote}」未在重读内容中逐字出现` })
  }
  switch (evidence.source) {
    case 'specification':
    case 'claims':
    case 'abstract': {
      const located = locateParagraph(content, evidence.paragraph)
      if (located === undefined) {
        findings.push({
          code: 'paragraph-unresolved',
          message: `段落定位「${evidence.paragraph}」无法在重读内容中解析`,
        })
        break
      }
      if (hasQuote && content.includes(evidence.quote) && !located.includes(evidence.quote)) {
        findings.push({
          code: 'quote-outside-paragraph',
          message: `段落「${evidence.paragraph}」不含原文片段「${evidence.quote}」`,
        })
      }
      break
    }
    case 'drawing':
    case 'cad-model':
      if (evidence.locator.trim() === '' || !content.includes(evidence.locator)) {
        findings.push({
          code: 'locator-unresolved',
          message: `定位「${evidence.locator}」未在重读内容中逐字出现`,
        })
      }
      break
    case 'user-confirmed':
      break
    /* v8 ignore next 2 -- EvidenceRef 是封闭联合，default 只用于类型穷尽检查。 */
    default:
      assertNever(evidence, 'evidence source')
  }
  return findings.length === 0
    ? { sourceIntegrity: 'passed', findings, contentDigest }
    : { sourceIntegrity: 'failed', findings, contentDigest }
}

/**
 * 按 `章节#序号` 或 `[0012]` 定位解析重读来源中的段落正文。
 * @param content - 重读的来源正文。
 * @param paragraph - 段落定位串。
 * @returns 解析到的段落文本；无法解析时为 undefined。
 */
export function resolveSpecificationParagraph(content: string, paragraph: string): string | undefined {
  return locateParagraph(content, paragraph)
}

/**
 * 在重读内容中解析段落定位。
 *
 * 支持 `[0012]` 括号编号与 `章节#序号` 两种形式。`drawing`／`cad-model` 的
 * `locator` 则以重读内容中的逐字出现为定位判据。`章节#序号` 的序号是标题下
 * 非空块（空行分隔）的 1 起序号，与语义抽取的 `specificationParagraphs`
 * 对同一标题的编号一致。
 * @param content - 重读的来源正文。
 * @param paragraph - 证据声明的段落定位。
 * @returns 定位到的段落文本；无法解析时为 undefined。
 */
function locateParagraph(content: string, paragraph: string): string | undefined {
  if (BRACKET_PARAGRAPH.test(paragraph)) return bracketParagraph(content, paragraph)
  const separator = paragraph.lastIndexOf('#')
  if (separator <= 0) return undefined
  const heading = paragraph.slice(0, separator).trim()
  const rawIndex = paragraph.slice(separator + 1)
  if (!PARAGRAPH_INDEX.test(rawIndex)) return undefined
  return headingParagraph(content, heading, Number(rawIndex))
}

/**
 * 取指定标题下第 `index` 个非空块；同名标题取首次出现。
 * @param content - 重读的来源正文。
 * @param heading - 标题文本，不含 `#`。
 * @param index - 标题下 1 起的非空块序号。
 * @returns 块文本；标题或序号不存在时为 undefined。
 */
function headingParagraph(content: string, heading: string, index: number): string | undefined {
  const lines = content.split('\n')
  const start = lines.findIndex(line => headingName(line) === heading)
  if (start < 0) return undefined
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (headingName(line) !== undefined) break
    body.push(line)
  }
  let seen = 0
  for (const block of body.join('\n').split(/\n\s*\n/)) {
    const text = block.trim()
    if (text === '') continue
    seen += 1
    if (seen === index) return text
  }
  return undefined
}

/**
 * 把 Markdown 标题行还原为标题文本。
 * @param line - 一行文本。
 * @returns 标题文本；不是标题行时为 undefined。
 */
function headingName(line: string): string | undefined {
  if (!/^#{1,6}\s+\S/u.test(line)) return undefined
  return line.replace(/^#{1,6}\s+/u, '').trim()
}

/**
 * 取括号编号标记的段落正文，直到下一个行首标记。
 * @param content - 重读的来源正文。
 * @param marker - 行首标记，如 `[0012]`。
 * @returns 标记后的段落正文；标记不存在或正文为空时为 undefined。
 */
function bracketParagraph(content: string, marker: string): string | undefined {
  const lines = content.split('\n')
  const start = lines.findIndex(line => line.trimStart().startsWith(marker))
  if (start < 0) return undefined
  const body: string[] = []
  for (const [index, line] of lines.entries()) {
    if (index < start) continue
    if (index > start && BRACKET_LINE.test(line.trimStart())) break
    body.push(index === start ? line.slice(line.indexOf(marker) + marker.length) : line)
  }
  const text = body.join('\n').trim()
  return text === '' ? undefined : text
}
