/**
 * 逐理由覆盖表：把每个法定理由声明为「有专属分析阶段」或「由撰写/确定性检查覆盖」。
 *
 * 覆盖表用 `Record<Ground, …>` 而不是 YAML：新增法定理由时 TypeScript 强制补行，
 * 识别表与覆盖表不会静默漂移。只有表里完全没有的理由才触发全量回退。
 *
 * @module @deepseek-ai/dsh-patent-core/workflow/plan-coverage
 */

import type {
  DesignInvalidationGround,
  InvalidationGround,
  ReexaminationGround,
} from '../notice/index.ts'
import type { GroundCoverage } from './plan-types.ts'

/** 支持计划编译的程序类型。 */
export type PlanProgram = 'invalidation' | 'reexamination' | 'design'

/** 无效宣告的逐理由覆盖。 */
export const INVALIDATION_COVERAGE: Record<InvalidationGround, GroundCoverage> = {
  novelty: { analyzedBy: 'novelty' },
  inventiveness: { analyzedBy: 'inventiveness' },
  disclosure: { handledBy: 'draft' },
  'claim-clarity': { handledBy: 'draft' },
  amendment: { handledBy: 'draft' },
  'subject-matter-art2': { handledBy: 'draft' },
  'subject-matter-art5': { handledBy: 'draft' },
  'subject-matter-art25': { handledBy: 'draft' },
  utility: { handledBy: 'draft' },
  'necessary-features': { handledBy: 'draft' },
  'divisional-amendment': { handledBy: 'draft' },
  'double-patenting': { handledBy: 'draft' },
}

/** 复审的逐理由覆盖（与无效共享前五项，另加实用新型客体）。 */
export const REEXAMINATION_COVERAGE: Record<ReexaminationGround, GroundCoverage> = {
  novelty: INVALIDATION_COVERAGE.novelty,
  inventiveness: INVALIDATION_COVERAGE.inventiveness,
  disclosure: INVALIDATION_COVERAGE.disclosure,
  'claim-clarity': INVALIDATION_COVERAGE['claim-clarity'],
  amendment: INVALIDATION_COVERAGE.amendment,
  'utility-model-subject-matter': { handledBy: 'draft' },
}

/** 外观设计无效的逐理由覆盖（当前无专属分析阶段）。 */
export const DESIGN_COVERAGE: Record<DesignInvalidationGround, GroundCoverage> = {
  'not-prior-design': { handledBy: 'draft' },
  'conflicting-application': { handledBy: 'draft' },
  'prior-right-conflict': { handledBy: 'draft' },
}

/**
 * 取某一程序的覆盖表。
 * @param program - 程序类型。
 * @returns 该程序的逐理由覆盖。
 */
export function coverageForProgram(program: PlanProgram): Readonly<Record<string, GroundCoverage>> {
  switch (program) {
    case 'invalidation':
      return INVALIDATION_COVERAGE
    case 'reexamination':
      return REEXAMINATION_COVERAGE
    case 'design':
      return DESIGN_COVERAGE
  }
}
