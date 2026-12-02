/**
 * 计划信号推导：从程序文书正文识别法定理由，供确定性计划编译选择分析阶段。
 *
 * 与 `grounds` 原子共用同一套识别函数与同一份 `grounds_text`/`input` 文本，
 * 因此编译器与运行时阶段的判断不会分叉。识别不调用模型。
 *
 * @module @deepseek-ai/dsh-patent-core/workflow/plan-signal
 */

import {
  identifyDesignGrounds,
  identifyInvalidationGrounds,
  identifyReexaminationGrounds,
} from '../notice/index.ts'
import type { PlanProgram } from './plan-coverage.ts'
import type { PlanSignal } from './plan-types.ts'
import type { WorkflowManifest } from './types.ts'

/**
 * 从 manifest 的 `grounds` 阶段参数解析程序类型。
 * @param manifest - 待编译的基础 manifest。
 * @returns 程序类型；没有理由识别阶段或参数非法时为 undefined。
 */
export function resolvePlanProgram(manifest: WorkflowManifest): PlanProgram | undefined {
  const stage = manifest.stages.find(item => item.atom === 'grounds')
  const program = stage?.params?.['ground_program']
  return program === 'invalidation' || program === 'reexamination' || program === 'design'
    ? program
    : undefined
}

/**
 * 推导案由信号。
 * @param program - 已解析的程序类型。
 * @param text - 用于识别理由的程序文书正文。
 * @param source - 正文的来源键，写入信号供审计。
 * @returns 案由信号。
 */
export function derivePlanSignal(
  program: PlanProgram,
  text: string,
  source: PlanSignal['source'],
): PlanSignal {
  const findings = program === 'invalidation'
    ? identifyInvalidationGrounds(text)
    : program === 'reexamination'
      ? identifyReexaminationGrounds(text)
      : identifyDesignGrounds(text)
  return {
    source,
    grounds: findings.map(finding => ({
      id: finding.ground,
      label: finding.label,
      article: finding.article,
      negated: finding.negated,
      matched: finding.matched,
    })),
  }
}
