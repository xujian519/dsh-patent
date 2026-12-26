/**
 * 撰写域原子：amendment-basis（A33 修改依据检查）。
 *
 * 专利法第三十三条：对发明和实用新型专利申请文件的修改不得超出原说明书和
 * 权利要求书记载的范围。判断标准是修改后的内容能否由原申请文件直接、毫无
 * 疑义地确定（审查指南第二部分第八章）。
 *
 * 本原子做字符级对照，不替代语义判断：
 * - 从答复正文中提取“修改后权利要求”段，按权项编号拆分；
 * - 与同号原权利要求对比，找出修改后新增的连续片段；
 * - 新片段在原说明书/原权利要求书中找不到记载时，列为疑似超范围项。单字片段
 *   也参与判定：插入一个 `不` 足以反转技术特征的限定方向，不能因为片段短而忽略。
 *
 * 没有修改后权利要求段时视为未修改权利要求（A33 不适用），放行并写明原因；
 * 检测到修改但缺少原申请文件时降级，避免用审查意见通知书冒充修改依据。
 * 字符级对照只能定位“未记载片段”，是否可直接、毫无疑义地确定仍需人工复核，
 * 报告末尾固定写明这一限制。
 */

import { type Atom } from '../../atom.ts'
import { type PipelineState, type StageExecuteInput, type StageHandler } from '../../handler.ts'
import { addedSpans, findBasisGap, normalize } from './amendment-basis-diff.ts'
import { extractClaimsSection, mentionsAmendment, parseClaims, type ClaimSegment } from './amendment-basis-text.ts'
import { degraded } from './llm.ts'
import { findMalformedKey, readStateText, resolveKeyList } from './state-keys.ts'

// 保持既有导入路径（claim-lint 与包入口）；实现位于 amendment-basis-text.ts。
export { extractClaimsSection } from './amendment-basis-text.ts'

/** 默认修改后权利要求文本键：显式修改稿优先，其次是答复正文。 */
export const DEFAULT_AMENDMENT_AMENDED_TEXT_KEYS: readonly string[] = [
  'amended_claims',
  'claims_draft',
  'draft',
  'response',
  'response_text',
]

/**
 * 默认原申请文件文本键。
 *
 * 只收明确表示“原申请”的键：`claim_text`/`claim`/`source_text` 在工作流里可能
 * 指向审查意见通知书或技术交底书，不能当作修改依据。
 */
export const DEFAULT_AMENDMENT_ORIGINAL_TEXT_KEYS: readonly string[] = [
  'original_text',
  'original_description',
  'description',
  'specification',
  'claims',
]

/** 原申请文件读取结果。 */
type OriginalBasis =
  | {
    kind: 'available'
    /** 原申请文件全文（用于片段检索）。 */
    text: string
    /** 原申请文件中的权项（可空）。 */
    claims: ClaimSegment[]
    /** 参与比对的状态键，按读取顺序。 */
    sources: string[]
  }
  | { kind: 'malformed'; key: string }
  | { kind: 'missing' }

/** 疑似超范围项：修改后新增片段在原申请文件中无记载。 */
export type AmendmentBasisViolation = {
  /** 修改后权项编号。 */
  claimNo: string
  /** 未在原申请文件中找到的连续片段。 */
  addedSpan: string
  /** 可直接展示给用户的说明。 */
  detail: string
}

/** amendment-basis 原子：A33 修改依据的确定性检查。 */
export const amendmentBasisAtom: Atom = {
  name: 'amendment-basis',
  description:
    '修改依据检查（A33）：提取修改后权利要求，逐项核对新增技术特征是否记载于原说明书或原权利要求书',
  category: 'gate',
  inputSchema: [...DEFAULT_AMENDMENT_AMENDED_TEXT_KEYS, ...DEFAULT_AMENDMENT_ORIGINAL_TEXT_KEYS],
  outputSchema: [
    'amendment_basis_report',
    'amendment_basis_passed',
    'amendment_basis_violations',
    'amendment_basis_pending',
    'amendment_basis_scope',
  ],
}

/**
 * 将“没有读到文本”区分为类型错误与输入缺失。
 * @param state - 阶段执行态。
 * @param keys - 候选键。
 * @returns 首个类型错误的键，或缺失标记。
 */
function missingOrMalformed(
  state: PipelineState,
  keys: readonly string[],
): { kind: 'malformed'; key: string } | { kind: 'missing' } {
  const malformed = findMalformedKey(state, keys)
  return malformed === undefined ? { kind: 'missing' } : { kind: 'malformed', key: malformed }
}

/** Whether a configured amended-text key carries a complete claim document rather than prose. */
function isClaimDocumentKey(key: string): boolean {
  return key === 'amended_claims'
    || key === 'claims_draft'
    || key.endsWith('_claims')
    || key.endsWith('_claims_draft')
}

/** One readable amended-claims candidate and its precedence. */
type AmendedCandidate = {
  readonly key: string
  readonly text: string
  readonly priority: number
}

/**
 * Select the authoritative amended-claims section from configured keys.
 * Complete claim-document keys may supply claims without a heading; prose draft
 * keys need an explicit amended-claims section. A prose section takes priority
 * over a raw legacy `claims_draft`, while explicit `amended_claims` wins over
 * both. Conflicting candidates at the winning level fail closed.
 * @param state - Stage execution state.
 * @param keys - Candidate keys in configured order.
 * @returns The selected section, or the reason no section was selected.
 */
function selectAmendedClaims(
  state: PipelineState,
  keys: readonly string[],
): { kind: 'section'; text: string } | { kind: 'none'; readable: string[]; malformedKey?: string } {
  const candidates: AmendedCandidate[] = []
  const readable: string[] = []
  let malformedKey: string | undefined
  for (const key of keys) {
    const text = readStateText(state, key)
    if (text === undefined) {
      if (state[key] !== undefined && typeof state[key] !== 'string' && malformedKey === undefined) malformedKey = key
      continue
    }
    readable.push(text)
    const claimDocument = isClaimDocumentKey(key)
    const section = extractClaimsSection(text)
    if (claimDocument) {
      let priority = 1
      if (key === 'amended_claims') priority = 0
      else if (section === undefined) priority = 2
      candidates.push({ key, text: section ?? text, priority })
    } else if (section !== undefined) {
      candidates.push({ key, text: section, priority: 1 })
    }
  }
  if (candidates.length === 0) {
    return { kind: 'none', readable, ...(malformedKey === undefined ? {} : { malformedKey }) }
  }
  const priority = Math.min(...candidates.map(candidate => candidate.priority))
  const winners = candidates.filter(candidate => candidate.priority === priority)
  const chosen = winners[0] as AmendedCandidate
  if (winners.some(candidate => candidate.text.trim() !== chosen.text.trim())) {
    return { kind: 'none', readable, malformedKey: chosen.key }
  }
  return { kind: 'section', text: chosen.text }
}

/**
 * 读取原申请文件。
 * @param state - 阶段执行态。
 * @param keys - 候选键，按优先级排列。
 * @returns 可用文本与权项；缺失或类型错误时说明原因。
 */
function readOriginalBasis(state: PipelineState, keys: readonly string[]): OriginalBasis {
  const texts: string[] = []
  const sources: string[] = []
  const claims: ClaimSegment[] = []
  const seen = new Set<string>()
  for (const key of keys) {
    const text = readStateText(state, key)
    if (text === undefined) continue
    if (seen.has(text)) continue
    seen.add(text)
    texts.push(text)
    sources.push(key)
    if (key === 'claims' || key === 'original_claims') {
      claims.push(...parseClaims(text))
    } else {
      const section = extractClaimsSection(text)
      if (section !== undefined) claims.push(...parseClaims(section))
    }
  }
  if (texts.length > 0) {
    return { kind: 'available', text: texts.join('\n'), claims, sources }
  }
  return missingOrMalformed(state, keys)
}

/** amendment-basis 执行器：修改后权项对原申请文件的确定性核对。 */
export class AmendmentBasisHandler implements StageHandler {
  readonly name = 'amendment-basis'
  readonly category = 'gate' as const

  /**
   * 执行修改依据检查。
   * @param input - 阶段执行输入（state 携带答复正文与原申请文件）。
   * @returns 报告、通过标记、疑似超范围项与比对来源。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state } = input
    const amendedKeys = resolveKeyList(state, 'amended_text_keys', DEFAULT_AMENDMENT_AMENDED_TEXT_KEYS)
    if (amendedKeys === undefined) {
      return degraded('amendment-basis', 'params.amended_text_keys 必须是非空字符串数组')
    }
    const originalKeys = resolveKeyList(state, 'original_text_keys', DEFAULT_AMENDMENT_ORIGINAL_TEXT_KEYS)
    if (originalKeys === undefined) {
      return degraded('amendment-basis', 'params.original_text_keys 必须是非空字符串数组')
    }

    const selection = selectAmendedClaims(state, amendedKeys)
    if (selection.kind === 'none') {
      if (selection.readable.length === 0) {
        if (selection.malformedKey !== undefined) {
          return degraded('amendment-basis', `${selection.malformedKey} 必须是字符串或字符串数组`)
        }
        return degraded('amendment-basis', '缺少答复正文（draft/response/amended_claims 均未提供）')
      }
      if (selection.malformedKey !== undefined) {
        return degraded('amendment-basis', `多个修改后权利要求候选内容不一致或类型错误（${selection.malformedKey}）`)
      }
      const amendedText = selection.readable.join('\n')
      if (mentionsAmendment(amendedText)) {
        return {
          amendment_basis_report:
            '修改依据检查（A33）：未执行（答复正文提到修改，但未找到“修改后权利要求”段，无法核对修改是否超范围；请补出修改后权利要求全文）',
          // 未执行记待核：passed 只表示「没有检出超范围」，不能表示「已核对」。
          amendment_basis_passed: true,
          amendment_basis_violations: [],
          amendment_basis_pending: [{
            code: 'A33-UNASSESSED',
            message: '答复正文提到修改但未找到「修改后权利要求」段，修改是否超范围未评估',
          }],
          amendment_basis_scope: '未找到修改后权利要求段（正文含修改表述）',
        }
      }
      return {
        amendment_basis_report:
          '修改依据检查（A33）：通过（未检测到“修改后权利要求”段，视为未修改权利要求，A33 不适用）',
        amendment_basis_passed: true,
        amendment_basis_violations: [],
        amendment_basis_scope: '未检测到修改后权利要求',
      }
    }
    const section = selection.text

    const original = readOriginalBasis(state, originalKeys)
    if (original.kind === 'malformed') {
      return degraded('amendment-basis', `${original.key} 必须是字符串或字符串数组`)
    }
    if (original.kind === 'missing') {
      return degraded(
        'amendment-basis',
        '检测到修改后权利要求，但缺少原申请文件（original_text/description/specification/claims）',
      )
    }

    const amendedClaims = parseClaims(section)
    const originalByNumber = new Map(original.claims.map(claim => [claim.number, claim.text]))
    const basis = normalize(original.text)
    const violations: AmendmentBasisViolation[] = []

    for (const claim of amendedClaims) {
      const sameNumber = originalByNumber.get(claim.number)
      const comparison =
        sameNumber ??
        (original.claims.length === 1 ? original.claims[0]?.text : undefined)
      const amendedText = normalize(claim.text)
      const spans =
        comparison !== undefined
          ? addedSpans(amendedText, normalize(comparison))
          : addedSpans(amendedText, basis)
      for (const span of spans) {
        const gap = findBasisGap(span, amendedText, basis)
        if (gap === undefined) continue
        violations.push({
          claimNo: claim.number,
          addedSpan: gap,
          detail: `修改后权利要求 ${claim.number} 新增片段「${gap}」未在原申请文件中记载`,
        })
      }
    }

    const passed = violations.length === 0
    return {
      amendment_basis_report: renderReport({
        passed,
        violations,
        claimNumbers: amendedClaims.map(claim => claim.number),
        scope: describeScope(original.sources),
      }),
      amendment_basis_passed: passed,
      amendment_basis_violations: violations,
      amendment_basis_scope: describeScope(original.sources),
    }
  }
}

/**
 * 描述比对来源。
 * @param sources - 参与比对的状态键。
 * @returns 人类可读的来源说明。
 */
function describeScope(sources: readonly string[]): string {
  const description = sources
    .map((source) => {
      if (source === 'claims' || source === 'original_claims') return '原权利要求书'
      if (source === 'specification' || source === 'description' || source === 'original_description') {
        return '原说明书'
      }
      return '原申请文件'
    })
    .filter((item, index, all) => all.indexOf(item) === index)
  return description.join(' + ')
}

/** 渲染检查报告。 */
function renderReport(options: {
  passed: boolean
  violations: readonly AmendmentBasisViolation[]
  claimNumbers: readonly string[]
  scope: string
}): string {
  const lines = [
    `修改依据检查（A33）：${options.passed ? '通过' : `未通过（${String(options.violations.length)} 处疑似新增）`}`,
    `- 比对来源：${options.scope}`,
    `- 修改后权项：${options.claimNumbers.join('、')}`,
  ]
  if (options.violations.length === 0) {
    lines.push('- 结论：修改后权项的新增内容均可在原申请文件中找到记载')
  } else {
    for (const violation of options.violations) {
      lines.push(`- ${violation.detail}`)
    }
  }
  lines.push('- 说明：字符级对照只定位未记载片段；是否可直接、毫无疑义地确定仍需人工复核')
  return lines.join('\n')
}
