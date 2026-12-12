/**
 * 答复域原子：claim-lint（修改后权利要求形式审查）。
 *
 * 包装本包 `claim-lint` 的 `lintClaimText`：按规则逐项判定编号连续性、引用方向、多项
 * 从属的择一引用与引用基础、从属权利要求以附加技术特征进一步限定等可机械判定的形式
 * 要求（专利法实施细则第二十二条第二款、第二十三条第三款；多项从属的择一引用与引用
 * 基础见《专利审查指南》第二部分第二章 3.3.2）。保护范围、新颖性、创造性不在本模块内判定。
 *
 * 检查对象按候选表优先级选取，与 `amendment-basis` 同源：答复链只产出答复正文
 * （`draft`），修改后权利要求写在其中的「修改后权利要求」段，因此先用
 * `extractClaimsSection` 截取该段；候选文本本身就是纯权利要求时直接检查。
 * 报告首行始终写明检查对象，因为回退到 `claims` 时那可能只是审查员引用的文本。
 * 全部候选都缺失时降级——答复未修改权项时属正常情形，不是阶段失败。
 */

import { type Atom } from '../../atom.ts'
import { getStateString, type PipelineState, type StageExecuteInput, type StageHandler } from '../../handler.ts'
import { lintClaimText, type ClaimLintReport } from '../../../claim-lint/index.ts'
import { extractClaimsSection } from './amendment-basis.ts'
import { degraded } from './llm.ts'

/** 一份候选检查对象：读取它的状态键，以及报告里说明其来源的文字。 */
type SourceCandidate = {
  readonly key: string
  readonly origin: string
  /** 该键装的是答复正文：权项只在「修改后权利要求」段里，没有该段就无从检查。 */
  readonly answerBody?: boolean
}

/**
 * 检查对象的候选文本键与来源说明，按优先级排列。
 *
 * 前五键是申请人自己的修改稿或答复正文；末尾的 `claims` 是调用方传入的权项，
 * 在答复链里可能就是审查员引用的文本，因此排在最后并单独标注。
 */
const SOURCE_CANDIDATES: readonly SourceCandidate[] = [
  { key: 'amended_claims', origin: '本次修改后的权利要求' },
  { key: 'claims_draft', origin: '本次修改后的权利要求' },
  { key: 'draft', origin: '答复正文「修改后权利要求」段', answerBody: true },
  { key: 'response', origin: '答复正文「修改后权利要求」段', answerBody: true },
  { key: 'response_text', origin: '答复正文「修改后权利要求」段', answerBody: true },
  { key: 'claims', origin: 'claims 入参（可能是审查员引用的权利要求，非申请人文本）' },
]

/** claim-lint 原子：修改后权利要求的形式审查（确定性，不调用模型）。 */
export const claimLintAtom: Atom = {
  name: 'claim-lint',
  description: '修改后权利要求形式审查（确定性）：编号连续、引用方向、多项从属引用基础；未修改权项的答复记为未评估，不算降级',
  category: 'gate',
  inputSchema: SOURCE_CANDIDATES.map(candidate => candidate.key),
  outputSchema: ['claim_lint_report', 'claim_lint_passed', 'claim_lint_findings'],
}

/**
 * 按优先级选出第一份非空文本。
 * @param state - 阶段执行态。
 * @returns 选中的候选与文本；全部为空时返回 undefined。
 */
function pickSource(state: PipelineState): { candidate: SourceCandidate; text: string } | undefined {
  for (const candidate of SOURCE_CANDIDATES) {
    const text = getStateString(state, candidate.key).trim()
    if (text.length > 0) return { candidate, text }
  }
  return undefined
}

/**
 * 把 lint 结果渲染成逐条可读报告。
 * @param report - `lintClaimText` 的完整结果。
 * @returns 无缺陷时的单句结论，或有缺陷时的逐条列表。
 */
function renderFindings(report: ClaimLintReport): string {
  if (report.findings.length === 0) return '未发现形式缺陷。'
  return report.findings.map((finding) => {
    const scope = finding.claim === null ? '全文' : `权利要求 ${finding.claim}`
    return `- [${finding.severity}] ${scope}｜${finding.rule}｜${finding.message}（依据：${finding.basis}）`
  }).join('\n')
}

/** claim-lint 阶段处理器：读取权项文本，产出判定与带法条依据的发现列表。 */
export class ClaimLintHandler implements StageHandler {
  readonly name = 'claim-lint'
  readonly category = 'gate' as const

  /**
   * 执行修改后权利要求的形式审查。
   * @param input - 阶段执行输入；`state` 携带修改稿、答复正文或调用方传入的权项。
   * @returns `claim_lint_report`（主输出，首行标明检查对象）、`claim_lint_passed` 与逐条发现；答复未修改权项时只写未评估报告。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const picked = pickSource(input.state)
    if (picked === undefined) {
      return degraded('claim-lint', '没有可检查的权利要求文本；答复未修改权项时属正常，检查结果记为未评估')
    }
    // 答复正文里权项只是其中一段；没有该标题段说明答复未修改权项，不能把意见陈述
    // 整篇当权项检查——那会报出一批与权项形式无关的缺陷。
    const section = extractClaimsSection(picked.text)
    if (section === undefined && picked.candidate.answerBody === true) {
      // 未修改权项是正常答复:记为未评估而不是降级。降级会把整次运行标成未完成,
      // 让一份合法的纯争辩答复看起来像失败的工作流产物。
      return {
        claim_lint_report: `未评估：答复正文（state.${picked.candidate.key}）没有「修改后权利要求」段；答复未修改权项时不检查权项形式。`,
      }
    }
    const report = lintClaimText(section ?? picked.text)
    const verdict = report.passed
      ? '通过'
      : `未通过（${report.errorCount} 项错误、${report.warningCount} 项警告）`
    return {
      claim_lint_report: `检查对象：${picked.candidate.origin}（state.${picked.candidate.key}）\n结论：${verdict}\n${renderFindings(report)}`,
      claim_lint_passed: report.passed,
      claim_lint_findings: report.findings,
    }
  }
}
