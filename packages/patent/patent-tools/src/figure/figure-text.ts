/**
 * 附图说明与正文的文本解析：图号、附图说明条目、标号引用与章节切分。
 *
 * 三个一致性消费者（跨图检查工具、说明书校验、workflow 原子）共用本模块的
 * 解析结果，判定本身在 `figure/figure-consistency.ts`。本模块只做文本到事实的
 * 转换，不产生通过/失败结论。
 * @module @deepseek-ai/dsh-patent-tools/figure/figure-text
 */

import { hasNumeralPrefix, isNumeralMeasurementSuffix, parseCnNumber, sectionBodies } from '@deepseek-ai/dsh-patent-core'
import { NUMERAL_REF_SOURCE, capturedNumeral, compareNumerals, createBareRefPattern, createBracketedRefPattern } from './numeral-token.ts'

/** Figure number token: Arabic digits (half- or full-width) or a Chinese numeral up to 999. */
const FIGURE_NUMBER_SOURCE = '(?:[0-9０-９]{1,3}|[零一二三四五六七八九十百]{1,6})'

/** A figure reference (`图1`, `图 一`) anywhere in the text. */
const FIGURE_REFERENCE_RE = new RegExp(`图\\s*(${FIGURE_NUMBER_SOURCE})`, 'g')

/**
 * Parse an Arabic or Chinese figure number.
 * @param raw - the number token.
 * @returns the number, or undefined when the token is not a numeral.
 */
export function parseFigureNumber(raw: string): number | undefined {
  // 全角数字在中文稿件里很常见；先归一，否则「图１」不会被识别成图 1。
  const normalized = raw.normalize('NFKC')
  if (/^\d+$/.test(normalized)) {
    const value = Number(normalized)
    return Number.isInteger(value) ? value : undefined
  }
  return parseCnNumber(normalized) ?? undefined
}

/**
 * Figure numbers in text order, including duplicates.
 * @param text - the text to scan.
 * @returns the parsed figure numbers.
 */
export function figureNumbersIn(text: string): number[] {
  const numbers: number[] = []
  for (const match of text.matchAll(FIGURE_REFERENCE_RE)) {
    const raw = match[1]
    /* v8 ignore next -- the pattern always captures the number group. */
    if (raw === undefined) continue
    const value = parseFigureNumber(raw)
    /* v8 ignore next -- the source only matches numeral tokens, so parsing succeeds. */
    if (value !== undefined) numbers.push(value)
  }
  return numbers
}

/** One drawing-description entry. */
export type DrawingEntry = {
  /** Parsed figure number. */
  number: number
  /** Text after the figure number, with leading connectors removed. */
  name: string
}

/** A separator that starts a new drawing-description entry. */
const ENTRY_SEPARATOR = /[；;。\n，,、]/

/** A connector that joins two figure numbers into one range (`图1至图3`). */
const RANGE_CONNECTOR = /^\s*(?:至|到|[-—–~～])\s*$/

/** A connector that lists several figure numbers under one description (`图1、图2`). */
const LIST_CONNECTOR = /^\s*(?:[、，,]|和|及|与)\s*$/u

/** One figure label inside the drawing description. */
type FigureLabel = {
  /** Parsed figure number. */
  number: number
  /** Offset of the `图` token. */
  start: number
  /** Offset just past the number token. */
  end: number
  /** Whether the label opens an entry, closes a range, joins a list, or only appears inside the previous entry's name. */
  role: 'entry' | 'range' | 'list' | 'reference'
}

/**
 * Classify one figure label by the text between it and the previous label.
 * @param first - whether this is the first label in the section.
 * @param gap - text between the previous label and this one.
 * @returns the label role.
 */
function figureLabelRole(first: boolean, gap: string): FigureLabel['role'] {
  if (first) return 'entry'
  if (RANGE_CONNECTOR.test(gap)) return 'range'
  if (LIST_CONNECTOR.test(gap)) return 'list'
  if (ENTRY_SEPARATOR.test(gap)) return 'entry'
  return 'reference'
}

/**
 * Parse the drawing-description entries (`图N为…`, `图N：…`, `图1，图2…`, `图1至图3…`).
 * A figure label followed by a separator opens a new entry, a label that closes a
 * range (`至`/`到`/`-`/`—`/`~`/`～`) adds every number up to it, and any other
 * label (such as `图2为图1中A处的放大图`) belongs to the entry being described.
 * @param section - the drawing-description body.
 * @returns one entry per described figure, in text order.
 */
export function drawingEntries(section: string): DrawingEntry[] {
  const labels: FigureLabel[] = []
  let labelEnd = 0
  for (const match of section.matchAll(FIGURE_REFERENCE_RE)) {
    const raw = match[1]
    /* v8 ignore next -- the pattern always captures the number group. */
    if (raw === undefined) continue
    const number = parseFigureNumber(raw)
    /* v8 ignore next -- the source only matches numeral tokens. */
    if (number === undefined) continue
    const start = match.index
    const end = start + match[0].length
    const gap = section.slice(labelEnd, start)
    const role = figureLabelRole(labels.length === 0, gap)
    labels.push({ number, start, end, role })
    labelEnd = end
  }

  const groups: { numbers: number[]; start: number; nameStart: number }[] = []
  for (const label of labels) {
    if (label.role === 'entry') {
      groups.push({ numbers: [label.number], start: label.start, nameStart: label.end })
      continue
    }
    // oxlint-disable-next-line typescript/no-non-null-assertion -- a non-first label always follows an entry, which opened a group.
    const group = groups[groups.length - 1]!
    if (label.role === 'range') {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- every group carries at least one number.
      const last = group.numbers[group.numbers.length - 1]!
      const from = Math.min(last, label.number)
      const to = Math.max(last, label.number)
      for (let n = from; n <= to; n += 1) {
        if (!group.numbers.includes(n)) group.numbers.push(n)
      }
      group.nameStart = label.end
    } else if (label.role === 'list') {
      // 并列图号共享同一条描述：号并入当前条目，图名从最后一个号之后开始。
      if (!group.numbers.includes(label.number)) group.numbers.push(label.number)
      group.nameStart = label.end
    }
  }

  return groups.flatMap((group, index) => {
    const next = groups[index + 1]
    const [name = ''] = section
      .slice(group.nameStart, next === undefined ? section.length : next.start)
      .split(/[；;。\n]/, 1)
    const cleaned = name.replace(/^[\s为是：:、，,。；;]*/, '')
    return group.numbers.map(number => ({ number, name: cleaned }))
  })
}

/**
 * 标号是否以独立数字 token 出现在给定文本中。
 *
 * 除字母数字外还要排除三类同形出现：编号词之后的序号（步骤1、第1步、实施例1、
 * 图1 等），以及「10℃」「10毫米」这类带单位的量值——它们都不是附图标记，误判
 * 会让标号一致性检查凭空多出一个引用。
 * @param text - 待检查文本。
 * @param numeral - 标号。
 * @returns 是否作为附图标记出现。
 */
export function mentionedAsToken(text: string, numeral: string): boolean {
  if (text === '') return false
  // 全角数字按半角比较：作者在正文里写「壳体１０」与标号表里的「10」是同一个标号。
  const haystack = text.normalize('NFKC')
  const target = numeral.normalize('NFKC')
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const pattern = new RegExp(`(?:^|[^0-9A-Za-z])${escaped}(?![0-9A-Za-z])`, 'gu')
  for (const match of haystack.matchAll(pattern)) {
    const matched = match[0]
    const start = match.index + matched.indexOf(target)
    const before = haystack.slice(0, start)
    const after = haystack.slice(start + target.length, start + target.length + 8)
    if (hasNumeralPrefix(before)) continue
    if (isNumeralMeasurementSuffix(after)) continue
    return true
  }
  return false
}

/**
 * 提取权利要求中带括号引用的附图标记（细则第二十二条第四款规定的引用形式）。
 * 编号词（步骤、公式、实施例等）与日期语境后的数字不算附图标记。
 * @param claims - 权利要求书全文；缺省时返回空数组。
 * @returns 去重后的标号列表（保持首次出现顺序）。
 */
export function extractClaimMarks(claims: string | undefined): string[] {
  if (claims === undefined || claims === '') return []
  return bracketedClaimRefs(claims, 40)
}

/**
 * Extract the drawing-description section body.
 * @param text - the specification text.
 * @returns the section body, or an empty string when the section is absent.
 */
export function getDrawingSection(text: string): string {
  return sectionBodies(text).find(section => section.name === '附图说明')?.body ?? ''
}

/**
 * Remove the drawing-description body from the text, leaving the body and the
 * claims as the places that reference figures.
 * @param text - the specification text.
 * @returns the text without the drawing-description body.
 */
export function withoutDrawingSection(text: string): string {
  const body = getDrawingSection(text)
  return body === '' ? text : text.replace(body, '')
}

/**
 * Count figure references inside the drawing-description section.
 * @param text - the specification text.
 * @returns the number of references inside that section.
 */
export function countInDrawingSection(text: string): number {
  return figureNumbersIn(getDrawingSection(text)).length
}

/**
 * Whether the text declares that the application has no drawings.
 * @param text - the specification text.
 * @returns true when the drawing section or body says so.
 */
export function declaresNoDrawings(text: string): boolean {
  return /无附图|没有附图|不含附图/.test(text)
}

/**
 * Whether the drawing-description section holds at least one figure entry.
 * @param text - the specification text.
 * @returns true when a figure number appears under the section heading.
 */
export function drawingSectionHasFigures(text: string): boolean {
  const section = sectionBodies(text).find(body => body.name === '附图说明')
  if (section === undefined) return false
  return drawingEntries(section.body).length > 0
}

/**
 * Non-numeric figure suffixes (`图1A`) are outside the first deterministic
 * rule set; callers list them as not assessed instead of guessing.
 * @param text - the specification text.
 * @returns whether any figure number carries a letter suffix.
 */
export function hasFigureNumberSuffix(text: string): boolean {
  return /图\s*[0-9０-９]+\s*[A-Za-z]/.test(text)
}

/** 附图说明中用「标号-名称」列出的标号；只认带连字符的登记式写法。 */
const DRAWING_MARK_RE = new RegExp(`(?:^|[；;\\n，,：:])\\s*(${NUMERAL_REF_SOURCE})\\s*[-–—]`, 'gu')

/**
 * 附图说明中显式写出的「标号-部件名」条目。
 * @param section - 附图说明正文。
 * @returns 归一的标号集合。
 */
export function drawingListedMarks(section: string): Set<string> {
  const marks = new Set<string>()
  // 全角标号先经 NFKC 归一，与识图结果和标号表的半角口径对齐。
  for (const match of section.normalize('NFKC').matchAll(DRAWING_MARK_RE)) {
    const mark = match[1]
    /* v8 ignore next -- the mark pattern always captures the mark group. */
    if (mark !== undefined) marks.add(mark)
  }
  return marks
}

/** 日期语境词：出现在四位数字之前时，这个数字是年份而不是部件标号。 */
const DATE_CONTEXT = /(?:申请|公开|公告|授权|优先权|专利|受理|提交|年|月|日)\s*$/

/** 回看日期语境词的字符数（「申请日(2023)」里前文到标号不超过 3 个字符）。 */
const DATE_CONTEXT_WINDOW = 12

/**
 * 四位数字是否其实是年份。
 *
 * 标号词法放宽到四位后，`申请日(2023)` 这类写法会被抽成标号 2023，再在「图中无
 * 此号」处报成假阳性。判据同时要求数值落在 1900–2099 与前文是日期语境，两者都
 * 满足才当年份；`壳体(2023)` 这种没有日期语境的四位标号照常参与比对。
 * @param token - 已归一的标号。
 * @param before - 标号之前的原文。
 * @returns 命中日期语境且数值落在年份区间时 true。
 */
function isYearLikeRef(token: string, before: string): boolean {
  if (token.length !== 4) return false
  const value = Number(token)
  if (value < 1900 || value > 2099) return false
  return DATE_CONTEXT.test(before.slice(-DATE_CONTEXT_WINDOW))
}

/**
 * 抽取权利要求/说明书中的附图标记（机械/实用新型口径：`壳体(10)`、`盖板20`、`阀座(1a)`）。
 *
 * 标号词法来自 `numeral-token`：检查侧接受字母后缀，使真实文本中的 `1a` 能被
 * 抽取出来参与比对，而不是静默退出校验。
 * @param text - 权利要求书或说明书正文。
 * @param limit - 最多收集的标记数。
 * @returns 去重并按标号数值升序排列的标记。
 */
export function extractClaimNumeralRefs(text: string | undefined, limit = 40): string[] {
  if (text === undefined || text === '') return []
  const found = new Set<string>()
  // ① 括号形：`(10)` / `（10）`；边界由共享词法提供，防四位年份被截出三位数字。
  for (const token of bracketedClaimRefs(text, limit)) {
    found.add(token)
    if (found.size >= limit) return [...found].sort(compareNumerals)
  }
  // ② 直连形：≥2 个汉字直接跟标号，其后是列举分隔符或行尾；只认枚举式裸标记，
  //    避免把数量词/数值范围判成附图标记。
  for (const match of text.matchAll(createBareRefPattern())) {
    const raw = match.slice(1).join('')
    const token = capturedNumeral(match)
    const tokenStart = (match.index) + match[0].length - raw.length
    const before = text.slice(0, tokenStart)
    if (hasNumeralPrefix(before) || isYearLikeRef(token, before)) continue
    found.add(token)
    if (found.size >= limit) break
  }
  return [...found].sort(compareNumerals)
}

/**
 * 抽取文中合法的括号形标号：排除编号词（步骤、公式等）与日期语境后的数字。
 * @param text - 权利要求或说明书正文。
 * @param limit - 最多收集的标号数。
 * @returns 去重后的标号，保持首次出现顺序。
 */
function bracketedClaimRefs(text: string, limit: number): string[] {
  const found: string[] = []
  for (const match of text.matchAll(createBracketedRefPattern())) {
    const token = capturedNumeral(match)
    const before = text.slice(0, match.index)
    if (hasNumeralPrefix(before) || isYearLikeRef(token, before)) continue
    if (!found.includes(token)) found.push(token)
    if (found.length >= limit) break
  }
  return found
}
