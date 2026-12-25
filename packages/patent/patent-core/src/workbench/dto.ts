/**
 * 专利制图工作台的版本化 DTO 契约。
 *
 * Host 只向浏览器发送版本化数据与内容摘要，不发送密钥或任意文件路径；案件与来源
 * 由 Host 在受限根内解析。受限编辑以绑定旧 artifact 摘要的命令进入 Host，返回新
 * 快照或结构化错误，浏览器不直接写 SVG、PDIR 或 artifact 文件。
 * @module @deepseek-ai/dsh-patent-core/workbench/dto
 */

import type { AnnotationPatch } from '../figure/annotation-patch.ts'
import type { FigureEvidenceGrade } from '../figure/acceptance.ts'
import type {
  AnnotationId,
  ApplicationType,
  CaseId,
  ComponentId,
  FigureId,
  PdirGeometry,
  PdirSemantic,
  SourceMediaType,
  ViewId,
} from '../figure/pdir.ts'
import type { FigureCheckReport, FigureCheckStatus, FigureSeverity } from '../figure/status.ts'
import type { WorkbenchDtoVersion } from './version.ts'

/** 工作台能力项；不可用的能力必须带具体原因。 */
export type WorkbenchCapabilityName =
  | 'read-only'
  | 'cad-source-review-threads'
  | 'restricted-edit'
  | 'b3-reduced-copy-review'
  | 'b4-finished-document-review'
  | 'd4-coverage-matrix'
  | 'mechanical-structure'
  | 'mechanical-assembly'
  | 'electronic-delivery'
  | 'native-xml-delivery'

/** 单一能力是否可用及限制原因。 */
export type WorkbenchCapability = {
  readonly name: WorkbenchCapabilityName
  readonly available: boolean
  readonly reason?: string
}

/** 案件概要引用的当前图版本指针。 */
export type WorkbenchCurrentVersion = {
  readonly figureNumber: number
  readonly figureId: FigureId
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly evidenceGrade?: FigureEvidenceGrade
}

/** 案件列表与基本信息；`caseId` 在受管模式中为稳定 MatterId，旧目录名仅由兼容读取器映射；`currentVersions` 指向当前已发布的不可变版本。 */
export type CaseSummary = {
  readonly version: WorkbenchDtoVersion
  readonly caseId: CaseId
  readonly title?: string
  readonly applicationType: ApplicationType
  readonly figureNumbers: readonly number[]
  readonly abstractFigureNumber?: number
  readonly currentVersions: readonly WorkbenchCurrentVersion[]
  readonly capabilities: readonly WorkbenchCapability[]
  readonly limitations: readonly string[]
}

/** 问题在图形或说明书中的定位；缺字段表示该层级不可定位。 */
export type FigureIssueLocation = {
  readonly figureNumber?: number
  readonly figureId?: FigureId
  readonly viewId?: ViewId
  readonly componentId?: ComponentId
  readonly annotationId?: AnnotationId
  readonly numeral?: string
  readonly region?: {
    readonly xMm: number
    readonly yMm: number
    readonly widthMm: number
    readonly heightMm: number
  }
  /** 说明书 `章节#段落` 定位，例如「具体实施方式#3」。 */
  readonly specParagraph?: string
}

/** 一条检查问题；实测值、规则来源与定位随问题一起展示。 */
export type FigureIssue = {
  readonly version: WorkbenchDtoVersion
  readonly check: string
  readonly severity: FigureSeverity
  readonly status: FigureCheckStatus
  readonly message: string
  readonly measured?: {
    readonly value: number | string
    readonly unit?: string
  }
  readonly ruleSource?: {
    readonly ruleId?: string
    readonly version?: string
    readonly citation?: string
  }
  readonly location: FigureIssueLocation
  /** 无图面或正文定位时为 false，`locationProblem` 说明原因。 */
  readonly locatable: boolean
  readonly locationProblem?: string
  readonly blockingReason?: string
  readonly suggestion?: string
  readonly evidenceRefs?: readonly string[]
}

/** 快照中携带的来源摘要；只暴露摘要与角色，不暴露文件路径。 */
export type WorkbenchSourceDigest = {
  readonly role: 'input' | 'geometry' | 'svg' | 'specification' | 'other'
  readonly mediaType: SourceMediaType
  readonly sha256: string
  readonly present: boolean
}

/** 单图当前版本的媒体摘要；预览内容由 Host 按案件与图号读取。 */
export type WorkbenchFigureMedia = {
  readonly kind: 'svg' | 'raster'
  readonly mediaType: SourceMediaType
  readonly sha256: string
  readonly bytes?: number
}

/** 单图检查报告集合；每项保留四态结论。 */
export type WorkbenchFigureChecks = {
  readonly renderCheck: FigureCheckReport
  readonly annotationCheck: FigureCheckReport
  readonly analysisComparison: FigureCheckReport
  readonly reproducibilityCheck: FigureCheckReport
  readonly evidenceCheck: FigureCheckReport
  readonly deliveryReview?: FigureCheckReport
  readonly compliance?: FigureCheckReport
}

/** 单图快照；`caseId`、`figureId`、`artifactRef` 与 `artifactDigest` 共同标识稳定案件、资源和不可变版本，同一版本的 PDIR-S/G、SVG/媒体摘要、检查与问题一起固定。 */
export type FigureCaseSnapshot = {
  readonly version: WorkbenchDtoVersion
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly evidenceGrade?: FigureEvidenceGrade
  readonly abstractFigure: boolean
  readonly pdir: {
    readonly semantic: PdirSemantic
    readonly geometry?: PdirGeometry
    readonly semanticDigest: string
    readonly sourceDigest: string
    readonly figureSourceDigest: string
  }
  readonly svgSha256: string
  readonly checkedSvgSha256: string
  readonly media: WorkbenchFigureMedia
  readonly checks: WorkbenchFigureChecks
  readonly issues: readonly FigureIssue[]
  readonly sourceDigests: readonly WorkbenchSourceDigest[]
  readonly capabilities: readonly WorkbenchCapability[]
}

/** 受限标注补丁请求；必须在旧 artifact 与 SVG 摘要上执行。 */
export type AnnotationPatchRequest = {
  readonly version: WorkbenchDtoVersion
  readonly requestId: string
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly svgSha256: string
  readonly patch: AnnotationPatch
  /**
   * Patch application mode; defaults to `full`. `narrow` allows only relabel and
   * view-name changes and never qualifies the revision for delivery approval.
   */
  readonly mode?: 'full' | 'narrow'
}

/** 工作台结构化错误码；客户端按此分支。 */
export type WorkbenchErrorCode =
  | 'INVALID_CASE_ID'
  | 'INVALID_FIGURE_ID'
  | 'PATH_NOT_ALLOWED'
  | 'CROSS_CASE_REFERENCE'
  | 'CASE_NOT_FOUND'
  | 'FIGURE_NOT_FOUND'
  | 'PROJECT_REQUIRED'
  | 'PROJECT_AMBIGUOUS'
  | 'PROJECT_NOT_FOUND'
  | 'ARTIFACT_UNREADABLE'
  | 'SVG_HASH_MISMATCH'
  | 'STALE_VERSION'
  | 'CONFLICT'
  | 'INVALID_ANCHOR'
  | 'ANCHOR_NOT_VISIBLE'
  | 'EMPTY_NAME'
  | 'OPERATION_NOT_ALLOWED'
  | 'APPROVAL_REQUIRED'
  | 'INVALID_INPUT'

/** 工作台结构化错误；`details.patentCaseCode` 保留案件层的具体原因，客户端可据此显示可执行的恢复提示。 */
export type WorkbenchError = {
  readonly code: WorkbenchErrorCode
  readonly message: string
  readonly details?: Readonly<Record<string, string | number | boolean | null>>
}

/** 受限补丁命令的结果；成功时携带新快照与重新审批要求。 */
export type AnnotationPatchResult = {
  readonly version: WorkbenchDtoVersion
  readonly requestId: string
  readonly status: 'applied' | 'awaiting-approval' | 'rejected' | 'stale' | 'conflict'
  readonly artifactRef?: string
  readonly artifactDigest?: string
  readonly snapshot?: FigureCaseSnapshot
  readonly approvalRequired?: boolean
  readonly invalidatesApproval?: boolean
  readonly error?: WorkbenchError
}
