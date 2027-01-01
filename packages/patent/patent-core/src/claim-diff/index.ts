/**
 * src/claim-diff — 两轮权利要求书的确定性比对。
 *
 * 输入是上一轮与本轮的权项文本，输出逐项变化：新增、删除、修改、编号调整、
 * 未改。两侧都先用 `claim-lint` 的 `parseClaimDocument` 切分，不另写解析器；
 * 对齐先按规范化正文（权项引用中的编号替换为占位符），再按权项号兜底，因此
 * 纯编号重排不会重复计入新增与删除。
 *
 * 比对只回答"文本上变了什么"，不判断修改是否超出原说明书与权利要求书的
 * 记载范围；`basisHint` 只是 A33 检查的候选定位，不是法律结论。
 * @module @deepseek-ai/dsh-patent-core/claim-diff
 */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import { parseClaimDocument } from '../claim-lint/parse.ts'
import { maskClaimReferences, toHalfWidth } from '../claim-lint/references.ts'
import type { ParsedClaim } from '../claim-lint/types.ts'

/** 一项权利要求相对上一轮的变化类型。 */
export type ClaimDiffKind = 'added' | 'removed' | 'amended' | 'renumbered' | 'unchanged'

/** 修改依据的候选位置；`specification` 留给同时持有说明书的调用方，本模块不产出。 */
export type ClaimDiffBasisHint = 'claims' | 'specification' | 'unresolved'

/** 一项权利要求的变化。 */
export type ClaimDiffEntry = {
  /** 变化类型。 */
  kind: ClaimDiffKind
  /** 本轮权项号；删除项取上一轮权项号。 */
  claimNo: number
  /** 编号调整时的上一轮权项号。 */
  previousNo?: number
  /** 上一轮正文；新增项缺席。 */
  before?: string
  /** 本轮正文；删除项缺席。 */
  after?: string
  /** 修改/新增项的 A33 依据候选；不是"修改不超范围"的结论。 */
  basisHint?: ClaimDiffBasisHint
}

/** 一次权利要求比对的完整结果。 */
export type ClaimDiffReport = {
  /** 两侧是否具备可比文本：每侧要么为空，要么解析出了至少一项权利要求。 */
  comparable: boolean
  /** 是否存在非 `unchanged` 的变化；不可比较时恒为 true，不能读作"未修改"。 */
  changed: boolean
  /** 逐项变化，按本轮权项号升序；删除项按上一轮权项号参与排序。 */
  diffs: ClaimDiffEntry[]
  /** 新增项数。 */
  added: number
  /** 删除项数。 */
  removed: number
  /** 修改项数。 */
  amended: number
  /** 仅编号变化的项数。 */
  renumbered: number
  /** 未改项数。 */
  unchanged: number
  /** 上一轮是否解析出至少一项权利要求；空文本为 false。 */
  previousParsed: boolean
  /** 本轮是否解析出至少一项权利要求；空文本为 false。 */
  nextParsed: boolean
  /** 非空文本却解析不出权项时的说明；正常输入为空。 */
  warnings: string[]
}

/** 全角标点→半角；只用于比对，不改写原文。 */
const PUNCTUATION: Readonly<Record<string, string>> = {
  '，': ',',
  '。': '.',
  '；': ';',
  '：': ':',
  '、': ',',
  '（': '(',
  '）': ')',
  '【': '[',
  '】': ']',
  '　': ' ',
}

/** 排序时同类权项号的先后：删除先于编号调整，其余按新增、修改、未改。 */
const KIND_ORDER: Readonly<Record<ClaimDiffKind, number>> = {
  removed: 0,
  renumbered: 1,
  added: 2,
  amended: 3,
  unchanged: 4,
}

/** 一条待比对的权项及其规范化正文。 */
type Candidate = {
  claim: ParsedClaim
  normalized: string
  used: boolean
}

/**
 * 规范化权项正文：全角数字转半角、全角标点统一、权项引用编号替换为占位符、
 * 去掉全部空白。引用编号替换让"只换号"的权项仍能按正文对齐。
 * @param text - 权项正文（不含行首编号）。
 * @returns 用于相等判断的规范化文本。
 */
function normalizeClaimText(text: string): string {
  const halfWidth = toHalfWidth(text)
    // The regex only matches the keys of PUNCTUATION, so the lookup is total here.
    .replace(/[，。；：、（）【】　]/g, char => PUNCTUATION[char] as string)
  return maskClaimReferences(halfWidth).replace(/\s+/g, '')
}

/**
 * 判断修改后的正文是否能在上一轮文本中找到新增片段，作为 A33 依据的候选。
 *
 * 只做文本包含检查：新片段出现在上一轮权项里，才提示 `claims`；否则交给
 * `amendment_basis` 继续追。本模块拿不到说明书，故不产出 `specification`。
 * @param before - 修改前正文。
 * @param after - 修改后正文。
 * @param previousDocument - 上一轮权利要求书全文。
 * @returns 依据候选。
 */
function amendmentBasisHint(
  before: string,
  after: string,
  previousDocument: string,
): ClaimDiffBasisHint {
  const beforeNorm = normalizeClaimText(before).replace(/[.;；。]$/, '')
  const afterNorm = normalizeClaimText(after).replace(/[.;；。]$/, '')
  if (!afterNorm.includes(beforeNorm)) return 'unresolved'
  const added = afterNorm.replace(beforeNorm, '')
  /* v8 ignore next -- a parsed claim has text, and identical amended text matches in the first pass. */
  if (added.length === 0) return 'unresolved'
  return normalizeClaimText(previousDocument).includes(added) ? 'claims' : 'unresolved'
}

/**
 * 按规范化正文把两侧权项一一配对。
 * @param previous - 上一轮候选。
 * @param next - 本轮候选。
 * @returns 已配对的两侧候选。
 */
function matchByText(
  previous: readonly Candidate[],
  next: readonly Candidate[],
): Array<{ before: Candidate; after: Candidate }> {
  const pairs: Array<{ before: Candidate; after: Candidate }> = []
  for (const candidate of previous) {
    const match = next.find(item => !item.used && item.normalized === candidate.normalized)
    if (match === undefined) continue
    candidate.used = true
    match.used = true
    pairs.push({ before: candidate, after: match })
  }
  return pairs
}

/**
 * 比对两轮权利要求书。
 * @param previous - 上一轮权利要求书全文。
 * @param next - 本轮权利要求书全文。
 * @returns 逐项变化、计数与解析告警。
 */
export function diffClaims(previous: string, next: string): ClaimDiffReport {
  const previousDocument = parseClaimDocument(previous)
  const nextDocument = parseClaimDocument(next)
  const warnings: string[] = []
  if (previous.trim().length > 0 && previousDocument.claims.length === 0) {
    warnings.push('上一轮文本未解析出权利要求（每项须以行首编号开头，如「1. …」）')
  }
  if (next.trim().length > 0 && nextDocument.claims.length === 0) {
    warnings.push('本轮文本未解析出权利要求（每项须以行首编号开头，如「1. …」）')
  }
  const previousCandidates: Candidate[] = previousDocument.claims.map(claim => ({
    claim,
    normalized: normalizeClaimText(claim.text),
    used: false,
  }))
  const nextCandidates: Candidate[] = nextDocument.claims.map(claim => ({
    claim,
    normalized: normalizeClaimText(claim.text),
    used: false,
  }))
  const entries: ClaimDiffEntry[] = []

  for (const { before, after } of matchByText(previousCandidates, nextCandidates)) {
    const renumbered = before.claim.number !== after.claim.number
    entries.push({
      kind: renumbered ? 'renumbered' : 'unchanged',
      claimNo: after.claim.number,
      ...(renumbered ? { previousNo: before.claim.number } : {}),
      before: before.claim.text,
      after: after.claim.text,
    })
  }

  for (const candidate of previousCandidates) {
    if (candidate.used) continue
    const match = nextCandidates.find(item => !item.used && item.claim.number === candidate.claim.number)
    if (match === undefined) {
      entries.push({ kind: 'removed', claimNo: candidate.claim.number, before: candidate.claim.text })
      continue
    }
    candidate.used = true
    match.used = true
    entries.push({
      kind: 'amended',
      claimNo: match.claim.number,
      before: candidate.claim.text,
      after: match.claim.text,
      basisHint: amendmentBasisHint(candidate.claim.text, match.claim.text, previous),
    })
  }

  for (const candidate of nextCandidates) {
    if (candidate.used) continue
    entries.push({
      kind: 'added',
      claimNo: candidate.claim.number,
      after: candidate.claim.text,
      basisHint: amendmentBasisHint('', candidate.claim.text, previous),
    })
  }

  entries.sort((left, right) => left.claimNo - right.claimNo || KIND_ORDER[left.kind] - KIND_ORDER[right.kind])
  const count = (kind: ClaimDiffKind): number => entries.filter(entry => entry.kind === kind).length
  const previousBlank = previous.trim().length === 0
  const nextBlank = next.trim().length === 0
  const previousParsed = previousDocument.claims.length > 0
  const nextParsed = nextDocument.claims.length > 0
  const comparable = (previousParsed || previousBlank) && (nextParsed || nextBlank)
  return {
    comparable,
    changed: !comparable || entries.some(entry => entry.kind !== 'unchanged'),
    diffs: entries,
    added: count('added'),
    removed: count('removed'),
    amended: count('amended'),
    renumbered: count('renumbered'),
    unchanged: count('unchanged'),
    previousParsed,
    nextParsed,
    warnings,
  }
}

/** 单段文本的预览长度；完整正文留在结构化结果里。 */
const PREVIEW_LIMIT = 120

/**
 * 截断长正文供人读摘要使用。
 * @param text - 原文。
 * @returns 不超过上限的文本，截断时带省略号。
 */
function preview(text: string | undefined): string {
  if (text === undefined) return '（无）'
  return text.length > PREVIEW_LIMIT ? `${text.slice(0, PREVIEW_LIMIT)}…` : text
}

/**
 * 把比对结果渲染为模型可读文本。
 * @param report - 比对结果。
 * @returns 逐项变化与计数；无变化时明示两轮一致。
 */
export function formatClaimDiffReport(report: ClaimDiffReport): string {
  const sameParsedClaims = report.comparable && report.previousParsed && report.nextParsed && !report.changed
  const header = `response_diff: 新增 ${report.added}、删除 ${report.removed}、修改 ${report.amended}、编号调整 ${report.renumbered}、未改 ${report.unchanged}${sameParsedClaims ? '（两版权项文本一致）' : ''}。`
  const lines = [header]
  for (const warning of report.warnings) lines.push(`- 警告：${warning}`)
  if (!report.comparable) {
    lines.push('两侧权项文本无法比较（至少一侧未解析出权利要求），不能判定是否修改权利要求。')
    return lines.join('\n')
  }
  if (!report.changed) {
    lines.push(
      report.previousParsed && report.nextParsed
        ? '两版权项文本一致，本次未修改权利要求。'
        : '两侧均为空，没有可比较的权利要求。',
    )
    return lines.join('\n')
  }
  for (const entry of report.diffs) {
    /* v8 ignore next -- closed ClaimDiffKind union; every variant is handled below. */
    switch (entry.kind) {
      case 'amended':
        lines.push(
          `- 权利要求 ${entry.claimNo}：修改（前：${preview(entry.before)} → 后：${preview(entry.after)}）`
          + (entry.basisHint === 'claims' ? '；依据候选：上一轮权项' : '；依据待 A33 检查'),
        )
        break
      case 'removed':
        lines.push(`- 权利要求 ${entry.claimNo}：删除（原：${preview(entry.before)}）`)
        break
      case 'added':
        lines.push(
          `- 权利要求 ${entry.claimNo}：新增（${preview(entry.after)}）`
          + (entry.basisHint === 'claims' ? '；依据候选：上一轮权项' : '；依据待 A33 检查'),
        )
        break
      case 'renumbered':
        lines.push(`- 权利要求 ${entry.claimNo}：由第 ${entry.previousNo ?? entry.claimNo} 项调整为第 ${entry.claimNo} 项（内容未改）`)
        break
      case 'unchanged':
        break
      default:
        /* v8 ignore next -- closed ClaimDiffKind union; assertNever checks exhaustiveness at compile time. */
        assertNever(entry.kind, 'ClaimDiffKind')
    }
  }
  return lines.join('\n')
}
