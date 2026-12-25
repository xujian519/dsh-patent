/**
 * 从权利要求书与说明书派生结构化权项输入。
 *
 * `validate_specification` 的 A31.1 单一性与 A26.4 覆盖矩阵是可选输入：工作流此前
 * 没有阶段写 `claim_units` / `coverage_entries`，两条判定实际永不运行。本模块提供
 * 确定性生产者：按权项编号切分权利要求书、识别独立/从属、抽特征，并把具体实施方式
 * 作为实施例出处；证据仍由判定器按特征文本核对，不在这里给出覆盖结论。编号后必须
 * 出现权利要求开头（`一种`、`根据权利要求` 等），列举子项与小数不会开新权项。
 * @module @deepseek-ai/dsh-patent-tools/tool/claim-inputs
 */

import { parseSafeClaimNumber, sectionBodies } from '@deepseek-ai/dsh-patent-core'
import type { ClaimUnitInput, CoverageEntryInput } from './spec-types.ts'
import { extractClaimFeatures } from './spec-claim-coverage.ts'

/**
 * 权项起始标记：`1.` / `2、` / `权利要求3：` 等行首编号。
 *
 * 句点后紧跟数字的是小数（`1.5 倍`），右括号结尾的是列举子项（`1）壳体`），两者都不开新权项。
 */
const CLAIM_MARKER = /^\s*(?:权利要求\s*)?(\d+)\s*[.、．：:](?!\d)\s*/u

/** 权项编号后应出现的权利要求开头；子项枚举与普通正文不满足。 */
const CLAIM_PREAMBLE = /^(?:一种|本实用新型|根据权利要求|如权利要求|依据权利要求|按照权利要求|权利要求\s*\d+)/u

/** 从属权利要求常见的引用开头；两个分支都要求出现在正文开头。 */
const DEPENDENT_PREFIX = /^(?:(?:根据|如|依据|按照)\s*权利要求\s*\d+|权利要求\s*\d+\s*(?:所述|中任一项|任一))/u

/** 一个权项段：编号与正文。 */
export type ClaimSegment = {
  /** 权项编号。 */
  number: number
  /** 权项正文（不含编号标记）。 */
  text: string
}

/** 切分结果：权项段与是否识别到编号。 */
type ClaimSplit = {
  /** 按出现顺序排列的权项段。 */
  segments: ClaimSegment[]
  /** 至少识别到一个权项编号时为 true；整段回退为权项 1 时为 false。 */
  numbered: boolean
}

/**
 * 按权项编号切分权利要求书；没有编号标记时整段视为权项 1。
 * @param claims - 权利要求书全文。
 * @returns 权项段与是否识别到编号。
 */
function segmentClaims(claims: string): ClaimSplit {
  const segments: ClaimSegment[] = []
  let current: { number: number; lines: string[] } | undefined
  let numbered = false
  for (const line of claims.split(/\r?\n/u)) {
    const marker = CLAIM_MARKER.exec(line)
    if (marker !== null) {
      /* v8 ignore next -- CLAIM_MARKER always captures the claim number. */
      const number = parseSafeClaimNumber(marker[1] as string)
      const text = line.slice(marker[0].length)
      // 编号递增且正文像权项开头才开新段；列举子项与小数的正文不满足。
      if (number !== undefined && number > (current?.number ?? 0) && CLAIM_PREAMBLE.test(text)) {
        if (current !== undefined) {
          segments.push({ number: current.number, text: current.lines.join('\n').trim() })
        }
        current = { number, lines: [text] }
        numbered = true
        continue
      }
    }
    if (current !== undefined) current.lines.push(line)
  }
  if (current !== undefined) {
    segments.push({ number: current.number, text: current.lines.join('\n').trim() })
  }
  const filled = segments.filter(segment => segment.number > 0 && segment.text.length > 0)
  if (filled.length > 0) return { segments: filled, numbered }
  const body = claims.trim()
  return { segments: body === '' ? [] : [{ number: 1, text: body }], numbered: false }
}

/**
 * 按权项编号切分权利要求书；没有编号标记时整段视为权项 1。
 * @param claims - 权利要求书全文。
 * @returns 按出现顺序排列的权项段；空文本返回空数组。
 */
export function splitClaims(claims: string): ClaimSegment[] {
  return segmentClaims(claims).segments
}

/**
 * 权利要求书是否带可识别的权项编号。
 * @param claims - 权利要求书全文。
 * @returns 至少一个权项按编号切分时 true；整段回退为一项时 false。
 */
export function hasClaimNumbering(claims: string): boolean {
  return segmentClaims(claims).numbered
}

/** 判断一个权项是否从属：引用开头即从属，其余按独立权项处理。 */
function isDependent(text: string): boolean {
  return DEPENDENT_PREFIX.test(text)
}

/** 取前序部分：`其特征在于` 之前；没有该标记时取前 80 字。 */
function preambleOf(text: string): string {
  // oxlint-disable-next-line typescript/no-non-null-assertion -- split always yields at least one element
  const before = text.split(/其特征在于/u)[0]!.trim()
  const candidate = before.length > 0 ? before : text.slice(0, 80).trim()
  return candidate.replace(/[，,。；;：:]+$/u, '').trim()
}

/** 取特征部分：`其特征在于` 之后；没有该标记时省略。 */
function characterizedOf(text: string): string | undefined {
  const parts = text.split(/其特征在于/u)
  if (parts.length < 2) return undefined
  const characterized = parts.slice(1).join('其特征在于').replace(/^[，,：:；;\s]+/u, '').trim()
  return characterized.length === 0 ? undefined : characterized
}

/**
 * 把权利要求书解析成结构化权项。
 * @param claims - 权利要求书全文。
 * @returns 权项列表；没有可解析文本时为空数组。
 */
export function deriveClaimUnits(claims: string): ClaimUnitInput[] {
  return splitClaims(claims).map((segment) => {
    const characterized = characterizedOf(segment.text)
    return {
      number: segment.number,
      kind: isDependent(segment.text) ? 'dependent' : 'independent',
      preamble: preambleOf(segment.text),
      ...(characterized === undefined ? {} : { characterized }),
    }
  })
}

/**
 * 说明书是否有非空的「具体实施方式」章节。
 *
 * 章节按 Markdown 标题切分；标题缺失或正文为空时，覆盖矩阵没有可核对的实施例出处。
 * @param text - 说明书全文。
 * @returns 有非空具体实施方式时 true。
 */
export function hasEmbodimentSection(text: string): boolean {
  return sectionBodies(text).some(section => section.name === '具体实施方式' && section.body.trim() !== '')
}

/**
 * 生成权项—实施例覆盖条目：逐权项抽特征，具体实施方式整段作为实施例出处。
 *
 * 出处取整段而不预先按特征筛选，避免把「10mm」与「10毫米」这类同一数值的不同写法
 * 误判为无出处；是否覆盖仍由 `checkEmbodimentCoverage` 按特征逐项核对。没有具体
 * 实施方式章节时返回空数组：缺少标题不足以判定权项未获支持。
 * @param claims - 权利要求书全文。
 * @param text - 说明书全文。
 * @returns 至少抽到一项特征的权项各一条；没有特征、没有权项或没有具体实施方式时为空数组。
 */
export function deriveCoverageEntries(claims: string, text: string): CoverageEntryInput[] {
  const implementation = sectionBodies(text).find(section => section.name === '具体实施方式' && section.body.trim() !== '')?.body.trim() ?? ''
  if (implementation === '') return []
  const entries: CoverageEntryInput[] = []
  for (const segment of splitClaims(claims)) {
    const features = extractClaimFeatures(segment.text)
    if (features.length === 0) continue
    entries.push({
      claim_id: `claim_${String(segment.number)}`,
      features,
      embodiment_refs: [implementation],
    })
  }
  return entries
}
