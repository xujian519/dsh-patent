/**
 * 成文复核的三项能力 seam（服务定义）。
 *
 * `patent-core` 只声明纯接口与错误分类，不读取文件、不渲染、不依赖 `patent-tools`：
 * - `AcceptanceArtifactReader` 完成“验收 ref → 记录 → artifactRef → artifact”的只读两级解析；
 * - `FigureVerification` 按 artifact 重新计算可重算的检查，并与验收记录比对；
 * - `ApprovalReceiptVerifier` 校验宿主签发的审批信封与预期摘要。
 *
 * `patent-filing` 通过工具工厂注入三者；任一缺失时按部署配置报 `setup_required`。
 * @example
 * ```ts
 * async function reconcile(
 *   reader: AcceptanceArtifactReader,
 *   verification: FigureVerification,
 *   caseDir: string,
 *   acceptanceRef: string,
 * ): Promise<FigureVerificationResult> {
 *   const read = await reader.read({ caseDir, acceptanceRef })
 *   return verification.verify({ caseDir, artifact: read.artifact, record: read.record })
 * }
 * ```
 * @module @deepseek-ai/dsh-patent-core/figure/verification
 */

import type { CaseCheckName, FigureAcceptanceFile, FigureAcceptanceRecord, FigureChecks } from './acceptance.ts'
import type { ApprovalDecision, ApprovalExpectation } from './approval.ts'
import type { FigureCheckReport } from './status.ts'
import type { CaseId } from './pdir.ts'
import type { VersionedDrawingArtifact } from './artifact.ts'

/** 能力 seam 的稳定错误分类；消费方据此决定拒绝、重试或 `setup_required`。 */
export type FigureCapabilityErrorCode =
  | 'provider-unavailable'
  | 'acceptance-unreadable'
  | 'acceptance-version-unsupported'
  | 'artifact-unreadable'
  | 'artifact-version-unsupported'
  | 'reference-mismatch'
  | 'content-mismatch'
  | 'receipt-untrusted-issuer'
  | 'receipt-ref-mismatch'
  | 'case-mismatch'
  | 'scope-mismatch'
  | 'digest-mismatch'
  | 'approval-rejected'
  | 'check-failed'
  | 'invalid-input'
  | 'not-assessed'

/** 能力 seam 的失败；`code` 是消费方唯一应分支的字段。 */
export class FigureCapabilityError extends Error {
  /** 稳定错误分类。 */
  readonly code: FigureCapabilityErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: FigureCapabilityErrorCode, message: string) {
    super(message)
    this.name = 'FigureCapabilityError'
    this.code = code
  }
}

/** 两级只读解析请求。 */
export type AcceptanceArtifactRequest = {
  /** 案件根目录；验收文件与制品目录都在其下。 */
  readonly caseDir: string
  /** `figure_acceptance@<完整 64 位 sha256>`。 */
  readonly acceptanceRef: string
  /** 验收文件含多图记录时用于选定唯一记录；单图文件可省略。 */
  readonly figureNumber?: number
}

/** 两级只读解析结果；`artifactRef` 必须与记录中的字段一致。 */
export type AcceptanceArtifactResult = {
  /** 调用方给出的完整验收引用。 */
  readonly acceptanceRef: string
  /** 解析后的验收文件。 */
  readonly acceptance: FigureAcceptanceFile
  /** 选定图的验收记录。 */
  readonly record: FigureAcceptanceRecord
  /** 记录中的完整 artifact 引用。 */
  readonly artifactRef: string
  /** 按 `artifactRef` 读取并校验版本后的 artifact。 */
  readonly artifact: VersionedDrawingArtifact
}

/**
 * 验收与 artifact 的只读两级引用读取。
 *
 * 实现必须逐级重算内容哈希：验收文件、记录中的 `artifactRef`、artifact 内的
 * `inputContent`／`geometryContent`／`supportingEvidence`。任一级不一致即抛
 * {@link FigureCapabilityError}，不得返回部分结果。
 */
export interface AcceptanceArtifactReader {
  /**
   * @param request - 案件目录、验收引用与可选图号。
   * @returns 验收文件、选定记录与 artifact。
   * @throws FigureCapabilityError 引用缺失、摘要不符或版本未发布。
   */
  read(request: AcceptanceArtifactRequest): Promise<AcceptanceArtifactResult>
}

/** 单图复核请求。 */
export type FigureVerificationRequest = {
  /** 案件根目录；提供方用于重读 artifact 内引用的原始内容。 */
  readonly caseDir: string
  readonly artifact: VersionedDrawingArtifact
  /** 待比对的验收记录；提供方不信任其 `status` 字段。 */
  readonly record: FigureAcceptanceRecord
}

/** 复核发现的差异或无法评估项。 */
export type FigureVerificationIssue = {
  readonly code: FigureCapabilityErrorCode
  readonly check: string
  /** 该问题定位的图号；无法定位到单图时省略。 */
  readonly figureNumber?: number
  readonly message: string
}

/** 复核结果；`consistent` 为 false 时消费方必须拒绝成文。 */
export type FigureVerificationResult = {
  /** 按 artifact 与原始证据重新计算的检查。 */
  readonly checks: FigureChecks
  /** 重算结果与记录逐项一致时为 true。 */
  readonly consistent: boolean
  readonly issues: readonly FigureVerificationIssue[]
}

/**
 * 按 artifact 重新计算可重算的检查。
 *
 * legacy v1 只能读取 `inputContent` 与已持久化的 HLR 证据；输入不足的检查写
 * `not_assessed`，不得仅凭记录中的 `passed` 放行。v2 从 PDIR 与 PDIR-G 重算。
 */
export interface FigureVerification {
  /**
   * @param request - artifact、验收记录与案件目录。
   * @returns 重算后的检查、一致性结论与差异列表。
   * @throws FigureCapabilityError artifact 不可读、版本未发布或原始内容摘要不符。
   */
  verify(request: FigureVerificationRequest): Promise<FigureVerificationResult>
}

/** 案级检查复核请求。 */
export type CaseCheckVerificationRequest = {
  /** 案件根目录；验收文件与全部图 artifact 从这里读取。 */
  readonly caseDir: string
  /** `figure_acceptance@<完整 64 位 sha256>`。 */
  readonly acceptanceRef: string
  /**
   * 已读取的验收文件；缺省时提供方按 `caseDir` 与 `acceptanceRef` 自行读取验收文件，
   * 不依赖调用方先选定某一张图的记录。
   */
  readonly acceptance?: FigureAcceptanceFile
  /**
   * 权项正文；给出时按它重新推导权项绑定，缺省时使用验收文件持久化的 `case.claimBindings`。
   */
  readonly claims?: readonly string[]
}

/** 案级检查复核结果。 */
export type CaseCheckVerificationResult = {
  /** 按全部图 artifact 与权项输入重算的三项案级检查。 */
  readonly checks: Readonly<Record<CaseCheckName, FigureCheckReport>>
  /** 重算结果与验收记录 `case.checks` 逐项一致时为 true。 */
  readonly consistent: boolean
  readonly issues: readonly FigureVerificationIssue[]
}

/**
 * 案级检查复核：从验收文件中的全部图 artifact 与权项输入重算三项案级检查。
 *
 * 记录不是权威；结果与 `case.checks` 不一致或任一检查非通过（`failed`/`not_assessed`）
 * 时，消费方在 `error` 门禁下拒绝。
 */
export interface CaseCheckVerification {
  /**
   * @param request - 案卷目录、验收引用、已读取的验收文件与可选权项正文。
   * @returns 重算的三项案级检查、一致性结论与差异列表。
   */
  verify(request: CaseCheckVerificationRequest): Promise<CaseCheckVerificationResult>
}

/** 审批校验请求。 */
export type ApprovalVerificationRequest = {
  /** 案件根目录；提供方从该目录的可信存储读取信封。 */
  readonly caseDir: string
  /** `figure_review@<完整 64 位 sha256>`；只接受内容寻址存储中的信封。 */
  readonly receiptRef: string
  /** 调用方确认的案件身份；与 receipt 的 `caseId` 不符即拒绝。 */
  readonly caseId: CaseId
  /** 调用方期望的 scope 与摘要；与 receipt 任一不符即拒绝。 */
  readonly expected: ApprovalExpectation
}

/** 审批校验结果；只在签发者可信、字段全部匹配且结论为 approved 时返回。 */
export type ApprovalVerificationResult = {
  readonly receiptRef: string
  readonly issuer: string
  readonly decision: ApprovalDecision
}

/**
 * 校验宿主签发的审批信封。
 *
 * 实现从 `caseDir` 的可信存储按 `receiptRef` 读取信封，重算 `receiptRef`、
 * 确认签发者在可信名单内、确认 `caseId` 与 scope 摘要匹配，并拒绝 `rejected`
 * 或过期凭证。普通 JSON 字段不能替代本接口，调用方也不自行读取信封。
 */
export interface ApprovalReceiptVerifier {
  /**
   * @param request - 案件目录、receipt 引用、案件身份与预期摘要。
   * @returns 通过校验的 receipt 元数据。
   * @throws FigureCapabilityError 信封不可读、签发者不可信、字段不匹配或结论为拒绝。
   */
  verify(request: ApprovalVerificationRequest): Promise<ApprovalVerificationResult>
}

/** 交付记录请求：把 DOCX、交付记录与可选 PDF 的摘要追加到 artifact 交付链。 */
export type FigureDeliveryRecordRequest = {
  /** 案件根目录；写入新的 `drawing_artifact` 时使用。 */
  readonly caseDir: string
  /** 验收记录指向的 artifact；其交付链尚未包含本次成文摘要。 */
  readonly artifact: VersionedDrawingArtifact
  /** 实际写出的 DOCX 完整 sha256。 */
  readonly docxSha256: string
  /** 交付记录正文的完整内容；摘要由提供方计算。 */
  readonly manifestText: string
  /** 实际交付的 PDF 完整 sha256；未交付 PDF 时省略。 */
  readonly pdfSha256?: string
}

/** 交付记录的预览或写入结果。 */
export type FigureDeliveryRecord = {
  /** 追加交付链后的新 `drawing_artifact@<64 位摘要>`。 */
  readonly artifactRef: string
  /** 追加后的 `artifactDigest`；`chain` 不进入摘要，故与输入相同。 */
  readonly artifactDigest: string
  /** 交付记录正文的完整 sha256。 */
  readonly manifestSha256: string
  /** 进入交付链的 PDF 摘要；未交付时省略。 */
  readonly pdfSha256?: string
}

/**
 * 把成文交付摘要追加到 artifact 交付链并保存为新的内容寻址制品。
 *
 * `preview` 只计算新引用，不写存储；`record` 在计算后写入案卷的制品存储。
 * 两者对同一输入必须返回相同引用，最终核验据此重算。
 */
export interface FigureDeliveryRecorder {
  /**
   * @param request - artifact、DOCX 摘要、交付记录正文与可选 PDF 摘要。
   * @returns 新 artifact 的引用与摘要。
   * @throws FigureCapabilityError 交付链已有不同摘要，或写入存储失败时。
   */
  record(request: FigureDeliveryRecordRequest): Promise<FigureDeliveryRecord>

  /**
   * @param request - 与 {@link record} 相同的输入。
   * @returns 将要写入的新 artifact 引用与摘要；不改变存储。
   * @throws FigureCapabilityError 交付链已有不同摘要时。
   */
  preview(request: FigureDeliveryRecordRequest): FigureDeliveryRecord
}

/** 能力的提供方集合；正式成文要求复核、读取与审批接线，交付引用另需记录器。 */
export type FigureCapabilityProviders = {
  readonly verification: FigureVerification
  readonly artifacts: AcceptanceArtifactReader
  readonly approvals: ApprovalReceiptVerifier
  /** 成文交付记录器；缺省时正式门禁不能输出内容寻址交付引用。 */
  readonly deliveries?: FigureDeliveryRecorder
  /** 案级检查复核；缺省时正式门禁按 `setup_required` 处理。 */
  readonly caseChecks?: CaseCheckVerification
  /** 成文预检能力；给出时 buildFiling 在操作内部解析附图输入并审计。 */
  readonly filingPreflight?: import('./filing-preflight.ts').FilingPreflightProvider
  /** 申请文件提交前审核 receipt 校验能力；给出时 buildFiling 可按引用重读并核对 digest。 */
  readonly filingReview?: import('../filing-review/verification.ts').FilingReviewReceiptVerifier
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * 成文复核的三项能力；由宿主组合在成文插件的同一服务领域内发布。
     * 未接线时为 `undefined`，成文门禁按 `figureEvidenceGate` 报 `setup_required` 或提示。
     */
    patentFigureCapabilities?: FigureCapabilityProviders
  }
}
