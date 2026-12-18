/**
 * Input, output, and shared vocabulary of the `validate_specification` checks.
 *
 * Every checker module reads these types; the tool assembly and the pure entry
 * point in `validate-specification.ts` own them.
 */

import type { FilingPreflightFigureContent } from '@deepseek-ai/dsh-patent-core'
import type { PatentType, TechDomain } from './draft-claims.ts'
import type { EvaluatedText } from '../internal/evaluated-input.ts'

/** Rule family a violation belongs to; per-family verdicts read this. */
export type SpecFamily =
  | 'structure'
  | 'title'
  | 'abstract'
  | 'description'
  | 'prohibitions'
  | 'figures'
  | 'claims'

/** One item a deterministic rule set cannot decide; surfaced instead of silently passing. */
export type SpecNotAssessed = {
  /** Stable identifier, shared with the workflow state and `legal-gaps`. */
  id: string
  /** Short human-readable label. */
  label: string
  /** Why deterministic rules cannot decide it. */
  reason: string
  /** Whether this missing assessment blocks formal submission. */
  blocking?: boolean
}

/** Tool input: the specification fields to validate. */
export type ValidateSpecificationInput = {
  /** Specification full text (markdown, with section headings). */
  text?: string
  /** Invention title (optional; length checked separately). */
  title?: string
  /** Abstract (optional; length / keyword line / five elements / drawing checked). */
  abstract?: string
  /** Explicit technical field for the abstract five-element check (optional; never inferred from tech_domain). */
  technical_field?: string
  /** Explicit main use for the abstract five-element check (optional; never inferred from effects). */
  main_use?: string
  /** Claims full text (optional; used for feature-coverage comparison). */
  claims?: string
  /** Technical domain; "chemical" enables the characterization-data check. */
  tech_domain?: TechDomain
  /** Patent type; a utility model requires drawings. Defaults to invention with a warning. */
  patent_type?: PatentType
  /** Whether the application has drawings; inferred from the text and figure analysis when absent. */
  has_drawings?: boolean
  /** Declared drawing count; compared with the drawing-description entries when supplied. */
  drawing_count?: number
  /** Abstract figure number from the request form; checked against existing figure numbers. */
  abstract_figure_number?: number
  /** Figure-analysis results (optional); enables figure-mark consistency. */
  figure_analysis?: FigureAnalysisResult[]
  /**
   * 预检阶段由同案 PDIR artifact 汇总的逐图内容、来源、用途与结构表达评估（可选）。
   * 给出时优先于 `figure_analysis` 的图名/组件线索判定实用新型结构表达。
   */
  figure_contents?: readonly FilingPreflightFigureContent[]
  /**
   * 当前作用域的附图标记表（可选）：图面标号须已在表中登记，否则报告未登记标号。
   * 由调用方读取标号表后传入，本工具不做文件访问。
   */
  numeral_table?: NumeralTableItem[]
  /** Structured claims (optional); enables the independent-claim unity check. */
  claim_units?: ClaimUnitInput[]
  /** Claim-to-embodiment entries (optional); enables the coverage matrix. */
  coverage_entries?: CoverageEntryInput[]
  /**
   * Upstream `enablement-report` atom output (optional). The deterministic rules
   * do not re-judge A26.3; the report is recorded as an evaluated input so a
   * later run can compare which upstream verdict this check was paired with.
   * When omitted or blank, the result lists `enablement` as not assessed.
   */
  enablement_report?: string
  /**
   * Upstream `claim-breadth` atom output (optional). The deterministic rules do
   * not re-judge A26.4 breadth; the report is recorded as an evaluated input so
   * a later run can compare which upstream verdict this check was paired with.
   * When omitted or blank, the result lists `claim-support-breadth` as not assessed.
   */
  claim_breadth_report?: string
}

/** One claim of the application, split into its preamble and characterizing part. */
export type ClaimUnitInput = {
  /** Claim number as printed in the claims. */
  number: number
  /** Whether the claim is an independent claim; only independent claims enter the unity check. */
  kind: 'independent' | 'dependent'
  /** Preamble, e.g. "一种智能门锁". */
  preamble: string
  /** Characterizing part (after "其特征在于"). */
  characterized?: string
}

/**
 * One claim-to-embodiment entry. Coverage is computed from `features` and
 * `embodiment_refs`; a caller-supplied coverage verdict is not part of the input.
 */
export type CoverageEntryInput = {
  /** Claim identifier of the form `claim_<n>`. */
  claim_id: string
  /** Technical features of that claim. */
  features: string[]
  /** Embodiment passages that support the claim. */
  embodiment_refs: string[]
}

/** One compliance violation. */
export type SpecViolation = {
  rule: string
  /** Rule family; `spec-check` derives per-family verdicts from it. */
  family: SpecFamily
  severity: 'error' | 'warning'
  /** Whether this rule violation blocks formal submission (independent of severity). */
  blocking?: boolean
  section?: string
  message: string
  suggestion?: string
  /**
   * Line (1-based) of the earliest literal hit in the checked text. Absent for
   * absence and aggregate checks (missing sections, coverage rates, numeric-range
   * coverage), and for checks reading a separate input field (title, abstract,
   * claims), where a line into the specification would point at nothing.
   */
  line?: number
  /** Sentence containing that hit; present exactly when `line` is. */
  matchedSentence?: string
}

/** The canonical validation result. */
export type ValidateSpecificationOutput = {
  passed: boolean
  score: number
  violations: SpecViolation[]
  /** 逐规则正式阻断结论；缺件、未评估阻断项和阻断违规任意一项存在即为 false。 */
  formalBlockingPassed: boolean
  /** 规范草案文本投影的摘要；与交付门禁的 draft 投影同源。 */
  draftDigest: string
  /** Items deterministic rules cannot decide; callers must surface these rather than read `passed` as full compliance. */
  not_assessed: SpecNotAssessed[]
  /** Identity of the text inputs this run read, so another run can be compared with it. */
  evaluated: EvaluatedText[]
}

/** A numeric range extracted from the specification. */
export type NumericRange = { min: number; max: number; unit: string }

/** One recognized figure component as read by the consistency checker. */
type FigureComponentRef = {
  /** Reference mark from the figure (Arabic numerals only). */
  refNumber: string
  /** 组件名称；参与结构表达证据判断。 */
  name?: string
  /** 组件类型（mechanical/electrical/...）；参与结构表达证据判断。 */
  kind?: string
  /** 组件功能描述。 */
  description?: string
}

/** 附图标记表的一项；文本核对只关心标号本身。 */
export type NumeralTableItem = {
  /** 附图标记号。 */
  numeral: string
}

/**
 * Minimal figure-analysis result consumed by this checker: `usable` and each
 * component's `refNumber` reconcile figure marks against the drawing-description
 * section, and `figureNumber` (optional) reconciles the abstract figure. Ported
 * from Sati's full `FigureAnalysisResult` (the rest is not needed here).
 */
export type FigureAnalysisResult = {
  /** Figure number of the analyzed drawing; absent for callers that only check marks. */
  figureNumber?: number
  /** Whether the analysis cleared the usable-confidence threshold. */
  usable: boolean
  /** 识图给出的图型（规范 id、别名或旧图型名）；用于判断是否表达产品结构。 */
  figureType?: string
  /**
   * Recognized components with their reference marks. Absent when the analysis
   * produced no component list; the consistency checker treats such a result as
   * unusable instead of reading it as "no marks found".
   */
  components?: FigureComponentRef[]
  /** 组件间连接关系；给出时作为结构表达的关系证据。 */
  connections?: readonly {
    readonly source: string
    readonly target: string
    readonly kind: string
    readonly description?: string
  }[]
}

/** Injectable dependencies for the `validate_specification` tool. */
export type ValidateSpecificationDeps = {
  /** Reports whether the RDKit chemistry engine is available for SMILES validation. Defaults to false (RDKit is not bundled in dsh). */
  isRdkitAvailable?: () => boolean
}
