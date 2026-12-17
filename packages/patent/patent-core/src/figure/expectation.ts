/**
 * 期望图面清单的纯类型。
 *
 * 清单是 PDIR-S 的检查视图，不是第二份语义事实源：组件、关系、标号与图注全部
 * 由 `projectExpectation()` 从同一份 PDIR-S 投影得到。读取方据此比对图面识别
 * 结果，不得再维护独立的提取器或 `LegacyExpectation`。
 * @module @deepseek-ai/dsh-patent-core/figure/expectation
 */

import type { DrawingTypeRef } from './artifact.ts'
import type {
  CaseId,
  Component,
  ComponentId,
  RelationId,
  RelationKind,
} from './pdir.ts'
import type { FigureAssessmentIssue } from './status.ts'

/** 期望清单中的一个部件；`refNumber` 为空串表示该部件尚未分配标号。 */
export type FigureExpectationComponent = {
  readonly id: ComponentId
  /** 附图标号；直接取 PDIR 组件的 `numeral`。 */
  readonly refNumber: string
  readonly name: string
  readonly kind?: Component['kind']
}

/** 期望清单中的一条关系；端点引用同一清单内的部件 id。 */
export type FigureExpectationRelation = {
  readonly id: RelationId
  readonly source: ComponentId
  readonly target: ComponentId
  readonly kind: RelationKind
  readonly direction: 'directed' | 'undirected'
  readonly label?: string
}

/**
 * 单图期望清单。
 *
 * `caseSemanticDigest` 覆盖整案共享语义，任一部件、关系或标号变化都会使旧清单
 * 失效；`figureSourceDigest` 只覆盖本图解析后的输入、其已带完整摘要的来源引用
 * 与已提交标号分配。
 */
export type FigureExpectationManifest = {
  readonly version: 1
  readonly caseId: CaseId
  readonly figureNumber: number
  readonly typeRef: DrawingTypeRef
  readonly caseSemanticDigest: string
  readonly figureSourceDigest: string
  /** `unavailable` 表示图型不携带结构化语义（如 escape hatch）。 */
  readonly extractionStatus: 'complete' | 'partial' | 'unavailable'
  readonly components: readonly FigureExpectationComponent[]
  readonly relations: readonly FigureExpectationRelation[]
  /** 关系清单的可用性：`available` 可核对；`not_assessed` 无可核对来源（如剖视图未给 `sections.relations`）；`not_applicable` 本图型无关系来源。 */
  readonly relationsStatus: 'available' | 'not_assessed' | 'not_applicable'
  /** 图注文字；取图节点上的 `caption` 注解，按注解顺序。 */
  readonly captions: readonly string[]
  readonly assessmentIssues: readonly FigureAssessmentIssue[]
}
