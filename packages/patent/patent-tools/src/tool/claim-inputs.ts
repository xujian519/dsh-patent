/**
 * 从权利要求书与说明书派生结构化权项输入。
 *
 * `validate_specification` 的 A31.1 单一性与 A26.4 覆盖矩阵是可选输入：工作流此前
 * 没有阶段写 `claim_units` / `coverage_entries`，两条判定实际永不运行。本模块提供
 * 确定性生产者：按权项编号切分权利要求书、识别独立/从属、抽特征，并把具体实施方式
 * 作为实施例出处；证据仍由判定器按特征文本核对，不在这里给出覆盖结论。切分与独立／
 * 从属身份复用 `claim-lint` 的解析器，子项与小数不会开新权项；无行首编号时整段回退
 * 为权项 1。
 * @module @deepseek-ai/dsh-patent-tools/tool/claim-inputs
 */

import { CHARACTERIZING_MARKER_RE, parseClaimDocument, sectionBodies } from '@deepseek-ai/dsh-patent-core'
import type { ClaimUnitInput, CoverageEntryInput } from './spec-types.ts'
import { extractClaimFeatures } from './spec-claim-coverage.ts'

/** 一个权项段：编号与正文（折行按共享解析器直接拼接）。 */
export type ClaimSegment = {
  /** 权项编号。 */
  number: number
  /** 权项正文（不含编号标记，折行已拼接）。 */
  text: string
}

/** 内部权项解析结果：在切分结果外保留共享解析器的独立／从属身份。 */
type ResolvedClaim = ClaimSegment & {
  /** 是否为独立权利要求。 */
  independent: boolean
}

/** 切分结果：权项段与是否识别到编号。 */
type ClaimSplit = {
  /** 按出现顺序排列的权项段。 */
  claims: ResolvedClaim[]
  /** 至少识别到一个权项编号时为 true；整段回退为权项 1 时为 false。 */
  numbered: boolean
}

/**
 * 解析权项正文的独立／从属身份：共享解析器要求已有在先权项才能展开概括引用，
 * 无编号回退时用一条合成在先权项承载，保证身份判定与编号文本同源。
 */
function fallbackIndependent(text: string): boolean {
  // 正文非空；前置可解析标题后，折叠为单行的正文必成为第 2 项。
  // oxlint-disable-next-line typescript/no-non-null-assertion -- non-empty body follows a parseable heading
  return parseClaimDocument(`1. 占位。\n2. ${text.replace(/\r?\n/gu, ' ')}`).claims[1]!.independent
}

/**
 * 按权项编号切分权利要求书；没有编号标记时整段视为权项 1。
 * @param claims - 权利要求书全文。
 * @returns 权项段与是否识别到编号。
 */
/** 兼容旧输入格式的权项标题：`权利要求1：`、`1：` 等行首编号。 */
const LEGACY_CLAIM_HEADING = /^\s*(?:权利要求\s*)?([0-9０-９]+)\s*[.、．：:](?![0-9０-９])\s*/u

/**
 * 把旧式权项标题规范为共享解析器接受的 `N. 正文` 行，保留正文内容。
 * @param claims - 权利要求书全文。
 * @returns 规范标题后的文本。
 */
function normalizeClaimHeadings(claims: string): string {
  return claims
    .split(/\r?\n/u)
    .map((line) => {
      const match = LEGACY_CLAIM_HEADING.exec(line)
      if (match === null) return line
      return `${match[1] as string}. ${line.slice(match[0].length)}`
    })
    .join('\n')
}

function segmentClaims(claims: string): ClaimSplit {
  const parsed = parseClaimDocument(normalizeClaimHeadings(claims)).claims
  if (parsed.length > 0) {
    return {
      claims: parsed.map(claim => ({ number: claim.number, text: claim.text, independent: claim.independent })),
      numbered: true,
    }
  }
  const body = claims.trim()
  return {
    claims: body === '' ? [] : [{ number: 1, text: body, independent: fallbackIndependent(body) }],
    numbered: false,
  }
}

/**
 * 按权项编号切分权利要求书；没有编号标记时整段视为权项 1。
 * @param claims - 权利要求书全文。
 * @returns 按出现顺序排列的权项段；空文本返回空数组。
 */
export function splitClaims(claims: string): ClaimSegment[] {
  return segmentClaims(claims).claims.map(claim => ({ number: claim.number, text: claim.text }))
}

/**
 * 权利要求书是否带可识别的权项编号。
 * @param claims - 权利要求书全文。
 * @returns 至少一个权项按编号切分时 true；整段回退为一项时 false。
 */
export function hasClaimNumbering(claims: string): boolean {
  return segmentClaims(claims).numbered
}

/** 取前序部分：特征部分标记之前；没有该标记时取前 80 字。 */
function preambleOf(text: string): string {
  const marker = CHARACTERIZING_MARKER_RE.exec(text)
  const before = (marker === null ? text : text.slice(0, marker.index)).trim()
  const candidate = before.length > 0 ? before : text.slice(0, 80).trim()
  return candidate.replace(/[，,。；;：:]+$/u, '').trim()
}

/** 取特征部分：特征部分标记之后；没有该标记时省略。 */
function characterizedOf(text: string): string | undefined {
  const marker = CHARACTERIZING_MARKER_RE.exec(text)
  if (marker === null) return undefined
  const characterized = text.slice(marker.index + marker[0].length).replace(/^[，,：:；;\s]+/u, '').trim()
  return characterized.length === 0 ? undefined : characterized
}

/**
 * 把权利要求书解析成结构化权项。
 * @param claims - 权利要求书全文。
 * @returns 权项列表；没有可解析文本时为空数组。
 */
export function deriveClaimUnits(claims: string): ClaimUnitInput[] {
  return segmentClaims(claims).claims.map((claim) => {
    const characterized = characterizedOf(claim.text)
    return {
      number: claim.number,
      kind: claim.independent ? 'independent' : 'dependent',
      preamble: preambleOf(claim.text),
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
