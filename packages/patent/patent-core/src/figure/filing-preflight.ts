/**
 * 申请文件成文前预检的能力接口。
 *
 * `buildFiling` 在操作内部先异步解析同案、同 artifact digest 的附图输入，
 * 再调用保持纯函数/同步的预检实现；本模块只声明跨包传递的数据结构。
 * @module @deepseek-ai/dsh-patent-core/figure/filing-preflight
 */

import type { SpecDraft } from '../draft/types.ts'
import type { PatentType } from '../claim-draft/index.ts'
import type { FigureCheckStatus } from './status.ts'
import type { FigureContentKind, FigureSourceKind } from './pdir.ts'

/** 预检读取的规则族。 */
export type FilingPreflightFamily =
  | 'structure'
  | 'title'
  | 'abstract'
  | 'description'
  | 'prohibitions'
  | 'figures'
  | 'claims'

/** 预检使用的一幅附图分析结果。 */
export type FilingPreflightFigureAnalysis = {
  /** 图号；缺省表示分析结果未带图号。 */
  readonly figureNumber?: number
  /** 分析结果是否可用。 */
  readonly usable: boolean
  /** 图型 id 或识图图型名；用于判断是否表达产品结构。 */
  readonly figureType?: string
  /** 识别出的组件；名称、类型与描述参与结构表达证据判断。 */
  readonly components?: readonly {
    readonly refNumber: string
    readonly name?: string
    readonly kind?: string
    readonly description?: string
  }[]
  /** 识别出的连接关系；给出时作为结构表达的关系证据。 */
  readonly connections?: readonly {
    readonly source: string
    readonly target: string
    readonly kind: string
    readonly description?: string
  }[]
}

/**
 * 预检使用的一张图的内容、来源与用途评估。
 *
 * `structureStatus` 由图型、来源与组件/视图/关系证据计算；缺证为 `not_assessed`，
 * 不伪造确定性违法结论。`applicationType` 取自 artifact 的 PDIR。
 */
export type FilingPreflightFigureContent = {
  readonly figureNumber: number
  readonly applicationType?: PatentType
  readonly content: FigureContentKind
  readonly source: FigureSourceKind
  readonly purpose: string
  readonly structureStatus: FigureCheckStatus
  readonly basis: readonly string[]
  readonly reason: string
}

/** 预检使用的附图标记表项。 */
export type FilingPreflightNumeral = {
  /** 已登记的附图标记号。 */
  readonly numeral: string
}

/** 预检未能解析的必需输入。 */
export type FilingPreflightMissingInput = {
  /** 稳定标识（如 `figure-analysis`、`numeral-table`）。 */
  readonly id: string
  /** 未评估项名称。 */
  readonly label: string
  /** 不能评估的原因。 */
  readonly reason: string
}

/** 预检解析出的附图输入；缺失的必需输入单列在 `missing`。 */
export type FilingPreflightInputs = {
  readonly figureAnalysis?: readonly FilingPreflightFigureAnalysis[]
  readonly numeralTable?: readonly FilingPreflightNumeral[]
  /** 逐图内容、来源、用途与结构表达评估；来自同案 PDIR artifact。 */
  readonly figureContents?: readonly FilingPreflightFigureContent[]
  /** 验收记录声明的申请类型；由成文调用方合并后传入，用于检测与草案/制品的冲突。 */
  readonly acceptanceApplicationType?: PatentType
  readonly missing: readonly FilingPreflightMissingInput[]
}

/** 一条预检违规；`blocking` 表示是否阻断正式提交。 */
export type FilingPreflightViolation = {
  readonly rule: string
  readonly family: FilingPreflightFamily
  readonly severity: 'error' | 'warning'
  readonly blocking: boolean
  readonly section?: string
  readonly message: string
  readonly suggestion?: string
  readonly line?: number
  readonly matchedSentence?: string
}

/** 一条预检未评估项；`blocking` 为 true 时阻断正式提交。 */
export type FilingPreflightNotAssessed = {
  readonly id: string
  readonly label: string
  readonly reason: string
  readonly blocking: boolean
}

/** 纯函数预检结果。 */
export type FilingPreflightReport = {
  readonly violations: readonly FilingPreflightViolation[]
  readonly notAssessed: readonly FilingPreflightNotAssessed[]
  readonly formalBlockingPassed: boolean
  /** 预检校验文本的四字段规范摘要（`draftTextsDigest`）；与 filing review receipt 的版本化草案投影摘要相互独立。 */
  readonly draftDigest: string
}

/** 指向同案验收 artifact 的绑定。 */
export type FilingPreflightBinding = {
  readonly figureNumber: number
  readonly artifactRef: string
  readonly artifactDigest: string
}

/** 异步解析附图输入的请求。 */
export type FilingPreflightResolveRequest = {
  /** 案卷目录；无附图时可为 undefined。 */
  readonly caseDir?: string
  /** 草案附图数。 */
  readonly figureCount: number
  /** 验收解析得到的同案 artifact 绑定。 */
  readonly bindings: readonly FilingPreflightBinding[]
}

/** 同步审计请求。 */
export type FilingPreflightAuditRequest = {
  readonly draft: SpecDraft
  readonly inputs: FilingPreflightInputs
  /** 验收记录声明的申请类型；输入未携带时用于冲突检测。 */
  readonly acceptanceApplicationType?: PatentType
}

/**
 * 成文预检能力：解析与审计分开，调用方先异步解析输入，再同步调用纯函数审计。
 */
export type FilingPreflightProvider = {
  /**
   * 解析同案、同 artifact digest 的 `figure_analysis` 与 `numeral_table`。
   * @param request - 案卷目录、附图数与验收绑定。
   * @returns 解析出的附图输入与缺失原因。
   */
  resolveFigureInputs(request: FilingPreflightResolveRequest): Promise<FilingPreflightInputs>
  /**
   * 对受控草案跑纯函数预检。
   * @param request - 已校验草案与解析出的附图输入。
   * @returns 逐规则结论、未评估项、`formalBlockingPassed` 与草案摘要。
   */
  auditDraft(request: FilingPreflightAuditRequest): FilingPreflightReport
}
