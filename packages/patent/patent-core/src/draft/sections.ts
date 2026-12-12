/**
 * 说明书五部分章节切分。
 *
 * 只认 `SPEC_PART_HEADINGS` 里登记的五个标题；标题与其正文按 `SPEC_PART_ORDER`
 * 的固定顺序描述，供草案装配与附图语义抽取共用同一份切分口径。
 *
 * 两个消费方对「什么算章节边界」要求不同：附图语义把任意级别的标题当边界，草案装配
 * 只认二级标题（`###` 子标题属于所在章节的正文）。差异由 {@link SpecSectionScanOptions}
 * 参数化，扫描与标题识别只有这一份实现。
 */

import { SPEC_PART_HEADINGS, SPEC_PART_ORDER } from './types.ts'
import type { SpecPartId } from './types.ts'

/** 五部分标题到 id 的映射；标题口径与 {@link SPEC_PART_HEADINGS} 同源。 */
const PART_BY_HEADING = new Map<string, SpecPartId>(
  SPEC_PART_ORDER.map(partId => [SPEC_PART_HEADINGS[partId], partId]),
)

/**
 * 把说明书章节标题解析为五部分 id。
 * @param title - 章节标题（不含 Markdown 标记）。
 * @returns 已登记的五部分 id；未知标题为 undefined。
 */
export function specPartOfHeading(title: string): SpecPartId | undefined {
  return PART_BY_HEADING.get(title)
}

/** One recognized section and the body under its heading. */
export type SpecSectionBody = {
  /** Section name as printed in the heading. */
  name: string
  /** 该标题对应的五部分 id。 */
  partId: SpecPartId
  /** 1-based line of the heading. */
  line: number
  /** Text between this heading and the next heading. */
  body: string
}

/** 扫描中发现的、不能作为五部分章节使用的标题。 */
export type SpecSectionIssue =
  | { kind: 'unknown'; title: string }
  | { kind: 'duplicate'; partId: SpecPartId }

/** 章节扫描选项。 */
export type SpecSectionScanOptions = {
  /** 视为章节标题的标题层级；缺省 1..6。 */
  levels?: readonly number[]
  /** 遇到该行（去首尾空白后相等）即停止扫描；缺省不停止。 */
  stopAt?: string
}

/** 章节扫描结果。 */
export type SpecSectionScan = {
  /** 识别到的章节，按出现顺序；重复标题各占一项。 */
  sections: SpecSectionBody[]
  /** 未登记与重复的标题，按出现顺序。 */
  issues: SpecSectionIssue[]
}

/** 章节标题行：`#` 到 `######` 加标题文字，按可接受的层级过滤。 */
function headingOf(line: string, levels: readonly number[]): { level: number; title: string } | undefined {
  const matched = /^(#{1,6})\s*(\S.*)$/.exec(line)
  if (matched === null) return undefined
  // oxlint-disable-next-line typescript/no-non-null-assertion -- the heading pattern always captures both groups.
  const level = matched[1]!.length
  if (!levels.includes(level)) return undefined
  // oxlint-disable-next-line typescript/no-non-null-assertion -- the heading pattern always captures both groups.
  return { level, title: matched[2]!.trim() }
}

/** 缺省接受的标题层级。 */
const ALL_HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const

/**
 * 扫描说明书章节：识别五个登记标题、报告未登记与重复标题，并给出每个章节的正文。
 *
 * 标题行按去首尾空白后的文本判定（Markdown 允许缩进标题），正文保留原始行。
 * @param text - 说明书文本。
 * @param options - 标题层级与停止标记。
 * @returns 章节与不合格标题。
 */
export function scanSectionBodies(text: string, options: SpecSectionScanOptions = {}): SpecSectionScan {
  const levels = options.levels ?? ALL_HEADING_LEVELS
  const lines = text.split('\n')
  const sections: SpecSectionBody[] = []
  const issues: SpecSectionIssue[] = []
  const seen = new Set<SpecPartId>()
  for (let index = 0; index < lines.length; index += 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- index is within the array bounds.
    const line = lines[index]!
    const trimmed = line.trim()
    if (options.stopAt !== undefined && trimmed === options.stopAt) break
    const heading = headingOf(trimmed, levels)
    if (heading === undefined) continue
    const partId = SPEC_PART_ORDER.find(candidate => SPEC_PART_HEADINGS[candidate] === heading.title)
    if (partId === undefined) {
      issues.push({ kind: 'unknown', title: heading.title })
      continue
    }
    if (seen.has(partId)) issues.push({ kind: 'duplicate', partId })
    seen.add(partId)
    const body: string[] = []
    let cursor = index + 1
    // oxlint-disable-next-line typescript/no-non-null-assertion -- the loop condition bounds cursor.
    while (cursor < lines.length && !isHeadingLine(lines[cursor]!, levels, options.stopAt)) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- the loop condition bounds cursor.
      body.push(lines[cursor]!)
      cursor += 1
    }
    sections.push({ name: heading.title, partId, line: index + 1, body: body.join('\n') })
    index = cursor - 1
  }
  return { sections, issues }
}

/** 该行是否结束当前章节：任一可接受层级的标题，或停止标记行。 */
function isHeadingLine(line: string, levels: readonly number[], stopAt: string | undefined): boolean {
  const trimmed = line.trim()
  if (stopAt !== undefined && trimmed === stopAt) return true
  return headingOf(trimmed, levels) !== undefined
}

/**
 * Split the specification into recognized section bodies.
 * @param text - the specification text.
 * @returns each recognized section with its heading line and body.
 */
export function sectionBodies(text: string): SpecSectionBody[] {
  return scanSectionBodies(text).sections
}
