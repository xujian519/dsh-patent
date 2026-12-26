/**
 * 说明书正文的原始标记检查。
 *
 * 申请文件正文是纯文本：HTML 与 DOCX 通道都不渲染 LaTeX、Markdown 或 HTML 标记。
 * 本检查在 validate_specification 层尽早报告这些标记（与草案校验的同一检测器）：
 * 说明书正文输入本身是 Markdown，放行 Markdown 语法；权利要求书、摘要与发明名称按
 * 纯文本拒绝 Markdown，并统一拒绝 LaTeX 与 HTML 标记。命中在正式提交预检中阻断。
 * @module @deepseek-ai/dsh-patent-tools/tool/spec-markup
 */

import { findRawMarkup, locationAt, type RawMarkupFinding } from '@deepseek-ai/dsh-patent-core'
import type { SpecViolation, ValidateSpecificationInput } from './spec-types.ts'

function message(label: string, finding: RawMarkupFinding): string {
  return `${label}含原始标记（${finding.reason}，命中 ${JSON.stringify(finding.excerpt)}）：${finding.suggestion}`
}

function rawMarkupViolation(label: string, finding: RawMarkupFinding, location?: { line: number; matchedSentence: string }): SpecViolation {
  return {
    rule: 'raw_markup',
    family: 'structure',
    severity: 'error',
    message: message(label, finding),
    suggestion: finding.suggestion,
    ...(location ?? {}),
  }
}

/**
 * 检查说明书正文、权利要求书、摘要与发明名称中的原始标记。
 * @param input - 说明文件字段（均为可选；只检查已给出的字段）。
 * @returns 逐字段至多一条违规；正文违规带命中行号与命中句。
 */
export function checkRawMarkup(
  input: Pick<ValidateSpecificationInput, 'text' | 'claims' | 'abstract' | 'title'>,
): SpecViolation[] {
  const violations: SpecViolation[] = []
  const text = input.text ?? ''
  const textFinding = findRawMarkup(text, { allowMarkdown: true })
  if (textFinding !== undefined) {
    violations.push(rawMarkupViolation('说明书正文', textFinding, locationAt(text, textFinding.index)))
  }
  const fields: readonly [string, string | undefined][] = [
    ['权利要求书', input.claims],
    ['说明书摘要', input.abstract],
    ['发明名称', input.title],
  ]
  for (const [label, value] of fields) {
    if (value === undefined) continue
    const finding = findRawMarkup(value)
    if (finding !== undefined) violations.push(rawMarkupViolation(label, finding))
  }
  return violations
}
