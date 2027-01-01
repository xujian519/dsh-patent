/**
 * 成文前的附图证据复核：按验收引用重读 artifact、重算检查并校验交付审批。
 *
 * 验收记录不是权威；本模块只信任 `patentFigureCapabilities` 提供方返回的结果。
 * 门禁为 `error` 时拒绝缺少提供方或不一致的成文，`warning` 只把结论交给调用方。
 * @module @deepseek-ai/dsh-patent-filing/filing/figure-evidence
 */

import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import {
  aggregateFigureStatus,
  figureAcceptanceEvidenceGrade,
  FigureCapabilityError,
  isNotMeasuredOnlyReport,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApprovalExpectation,
  FigureAcceptanceFile,
  FigureCapabilityProviders,
  FigureCheckReport,
  FigureCheckStatus,
  FigureChecks,
  FigureEvidenceGrade,
  FigureVerificationIssue,
  FigureVerificationResult,
  PatentType,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { PatentFilingError } from '../types.ts'
import type { FigureEvidenceGate, FigureEvidenceSummary } from '../types.ts'
import { resolveCaseDir } from './case-dir.ts'
import type { BuildEngineOptions, BuildFilingInput } from './engine.ts'
import { readFigureFileBounded } from './figure-source.ts'

/** 草案附图与 artifact 的绑定；成文交付记录用它记录源图摘要。 */
export type FigureEvidenceBinding = {
  /** 验收引用。 */
  readonly acceptanceRef: string
  /** artifact 的完整引用。 */
  readonly artifactRef: string
  /** 验收记录指向的 artifact。 */
  readonly artifact: VersionedDrawingArtifact
  /** 验收记录的 `recordDigest`。 */
  readonly recordDigest: string
  /** 草案 `figures` 中与 artifact 图号对应的下标。 */
  readonly figureIndex: number
  /** 实际源图路径。 */
  readonly sourcePath: string
  /** 源图字节的完整 SHA-256。 */
  readonly sourceSha256: string
  /** 源图类别。 */
  readonly sourceKind: 'svg' | 'raster'
  /** 验收记录给出的图证据等级；无法确定时缺省。 */
  readonly evidenceGrade?: FigureEvidenceGrade
}

/** 附图证据解析的返回值；门禁关闭或未给引用时都为空。 */
export type FigureEvidenceOutcome = {
  /** 第一张图的复核摘要；单图调用与旧消费方使用。 */
  readonly summary?: FigureEvidenceSummary
  /** 第一张图的源图绑定；单图调用与旧消费方使用。 */
  readonly binding?: FigureEvidenceBinding
  /** 全部附图的复核摘要，按图号顺序。 */
  readonly summaries?: readonly FigureEvidenceSummary[]
  /** 全部附图的源图绑定，按图号顺序。 */
  readonly bindings?: readonly FigureEvidenceBinding[]
  /** 门禁为 `warning` 时记录的全部问题（含未评估项）。 */
  readonly warnings: string[]
  /** 已读取的验收文件；读取成功时给出，供案级检查复核。 */
  readonly acceptance?: FigureAcceptanceFile
}

/** 单图证据评估的输入；拼版与成文共用同一份判据。 */
export type FigureEvidenceRequest = {
  /** 已解析的案卷目录。 */
  readonly caseDir: string
  /** `figure_acceptance@<64 位摘要>`。 */
  readonly acceptanceRef: string
  /** 目标图号；缺省时由验收记录决定。 */
  readonly figureNumber?: number
  /** 草案附图，按图号 1..N 排列；评估器按记录图号取源图。 */
  readonly sourcePaths: readonly string[]
  /** 门禁档位。 */
  readonly gate: FigureEvidenceGate
  /** 已接线的附图能力提供方。 */
  readonly providers: FigureCapabilityProviders
  /** 调用方取消信号。 */
  readonly signal: AbortSignal
}

/**
 * 安全读取 v2 artifact 的 PDIR 申请类型；缺 pdir 的损坏输入返回 undefined，由后续校验报错。
 * @param artifact - 版本化 artifact。
 * @returns 申请类型；legacy 或结构不完整时 undefined。
 */
function artifactApplicationType(artifact: VersionedDrawingArtifact): PatentType | undefined {
  if (artifact.version !== 2) return undefined
  const structured: { readonly pdir?: { readonly document?: { readonly applicationType?: PatentType } } } = artifact
  return structured.pdir?.document?.applicationType
}

/**
 * 按验收引用重算单图证据，并按门禁档位拒绝或记提示。
 *
 * `pdir` 等级的 `error` 门禁要求正式 PDIR artifact、五项检查重算一致、`consistent=true`、
 * 无阻断或未评估事项、人工复核已批准且审批 receipt 验证成功、源图字节匹配；`basic`
 * 等级要求 `renderCheck`、`deliveryReview` 通过且检查一致，并同样校验审批与源图绑定。
 * `warning` 不拒绝，把全部问题（含未评估项）记入提示。
 * @param request - 案卷目录、验收引用、图号、草案附图、门禁档位、能力提供方与取消信号。
 * @returns 证据摘要、门禁提示与源图绑定。
 * @throws PatentFilingError 门禁为 `error` 且存在阻断问题时。
 */
export async function evaluateFigureEvidence(request: FigureEvidenceRequest): Promise<FigureEvidenceOutcome> {
  const { caseDir, acceptanceRef, gate, providers, signal } = request
  signal.throwIfAborted()
  let read
  try {
    read = await providers.artifacts.read({
      caseDir,
      acceptanceRef,
      ...(request.figureNumber === undefined ? {} : { figureNumber: request.figureNumber }),
    })
  } catch (error) {
    const label = request.figureNumber === undefined
      ? '验收记录不可读'
      : `图 ${String(request.figureNumber)} 的验收记录不可读`
    return evidenceFailure(gate, label, error)
  }
  const declaredGrade = figureAcceptanceEvidenceGrade(read.record)
  const evidenceRoute = declaredGrade ?? 'pdir'
  if (gate === 'error' && evidenceRoute === 'pdir') requireFormalPdirArtifact(read.artifact)
  let verified: FigureVerificationResult
  try {
    verified = await providers.verification.verify({
      caseDir,
      artifact: read.artifact,
      record: read.record,
    })
  } catch (error) {
    return evidenceFailure(gate, `图 ${String(read.artifact.figureNumber)} 的附图检查重算失败`, error)
  }
  const issues: FigureVerificationIssue[] = [...verified.issues]
  const artifactType = artifactApplicationType(read.artifact)
  const recordedType = read.record.applicationType
  const criteriaType = read.record.reviewCriteria?.delivery?.patentType
  if (artifactType !== undefined && recordedType !== undefined && recordedType !== artifactType) {
    issues.push({
      code: 'content-mismatch',
      check: 'applicationType',
      message: `验收记录申请类型 ${recordedType} 与 artifact 的 PDIR 申请类型 ${artifactType} 不一致；不得静默采用较宽松者`,
    })
  }
  if (artifactType === 'utility_model' && recordedType === undefined && criteriaType === undefined) {
    issues.push({
      code: 'not-assessed',
      check: 'applicationType',
      message: '验收记录未声明申请类型，而 artifact 的 PDIR 为 utility_model；正式交付不得静默按发明推断，请补写 applicationType 或 reviewCriteria.delivery.patentType',
    })
  }
  if (artifactType !== undefined && criteriaType !== undefined && criteriaType !== artifactType) {
    issues.push({
      code: 'content-mismatch',
      check: 'applicationType',
      message: `验收记录交付复核申请类型 ${criteriaType} 与 artifact 的 PDIR 申请类型 ${artifactType} 不一致`,
    })
  }
  const manualReview = read.record.manualReview.status
  if (manualReview === 'approved') {
    const receiptRef = read.record.manualReview.approvalReceiptRef
    if (receiptRef === undefined) {
      issues.push({
        code: 'content-mismatch',
        check: 'manual-review',
        message: '人工复核标记为 approved，但验收记录没有 approvalReceiptRef',
      })
    } else {
      try {
        await providers.approvals.verify({
          caseDir,
          receiptRef,
          caseId: read.artifact.caseId,
          expected: deliveryExpectation(read.artifact),
        })
      } catch (error) {
        issues.push(approvalIssue(error))
      }
    }
  } else if (manualReview === 'pending') {
    issues.push({ code: 'not-assessed', check: 'manual-review', message: '人工复核尚未完成' })
  } else {
    issues.push({ code: 'approval-rejected', check: 'manual-review', message: '人工复核结论为 rejected' })
  }
  const bound = await bindSourceFigure(request.sourcePaths[read.artifact.figureNumber - 1], read.artifact)
  if (bound.issue !== undefined) issues.push(bound.issue)
  const aggregate = aggregateEvidenceChecks(verified.checks, evidenceRoute)
  if (aggregate === 'not_assessed' && !issues.some(issue => issue.code === 'not-assessed')) {
    issues.push({ code: 'not-assessed', check: 'aggregate', message: '存在未评估的检查，不能作为正式交付依据' })
  }
  if (aggregate === 'failed' && !issues.some(issue => issue.code === 'check-failed')) {
    issues.push({
      code: 'check-failed',
      check: 'aggregate',
      message: evidenceRoute === 'basic' || evidenceRoute === 'draft' ? '基础图证据检查未通过，不能作为交付依据' : '图证据检查未通过，不能作为交付依据',
    })
  }
  const figureNumber = read.artifact.figureNumber
  const localizedIssues = issues.map(issue => localizeFigureIssue(issue, figureNumber))
  const evidenceGrade = declaredGrade
    ?? (aggregate === 'passed' && verified.consistent && verified.issues.length === 0 ? 'pdir' : undefined)
  const summary: FigureEvidenceSummary = {
    acceptanceRef,
    figureNumber,
    artifactRef: read.artifactRef,
    ...(evidenceGrade === undefined ? {} : { evidenceGrade }),
    consistent: verified.consistent,
    status: aggregate,
    manualReview,
    ...(read.record.manualReview.approvalReceiptRef === undefined
      ? {}
      : { approvalReceiptRef: read.record.manualReview.approvalReceiptRef }),
    issues: localizedIssues,
  }
  if (gate === 'error' && (localizedIssues.length > 0 || !verified.consistent)) {
    throw new PatentFilingError(
      `附图证据未通过复核（${acceptanceRef}，图 ${String(figureNumber)}）：${localizedIssues
        .map(issue => `${issue.check}: ${issue.message}`)
        .join('；') || '复核结果不一致'}`,
      'figure_evidence_rejected',
    )
  }
  const warnings = localizedIssues.map(issue => `附图证据：${issue.check}：${issue.message}`)
  if (bound.binding === undefined) return { summary, warnings, acceptance: read.acceptance }
  return {
    summary,
    warnings,
    acceptance: read.acceptance,
    binding: {
      acceptanceRef,
      artifactRef: read.artifactRef,
      artifact: read.artifact,
      recordDigest: read.record.recordDigest,
      ...bound.binding,
      ...(evidenceGrade === undefined ? {} : { evidenceGrade }),
    },
  }
}

/**
 * 按验收引用重算附图证据，并按门禁档位拒绝或记提示。
 *
 * 成文请求里的 `acceptanceRef` 指向案件级验收文件；本函数按草案附图顺序逐图评估，
 * 任一张未通过即拒绝整次成文。
 * @param input - 成文请求中的案号、验收引用与草案附图。
 * @param options - 能力查取函数与门禁档位。
 * @param cwd - 工作目录，用于解析案卷目录。
 * @param signal - 调用方取消信号。
 * @returns 全部附图的证据摘要、门禁提示与源图绑定，按图号顺序。
 * @throws PatentFilingError 门禁为 `error` 且缺少验收引用、提供方或任一图未通过时。
 */
export async function resolveFigureEvidence(
  input: BuildFilingInput,
  options: BuildEngineOptions,
  cwd: string,
  signal: AbortSignal,
): Promise<FigureEvidenceOutcome> {
  const gate = options.figureEvidenceGate ?? 'error'
  if (gate === 'off') return { warnings: [] }
  const figureCount = input.content.figures.length
  if (figureCount === 0) return { warnings: [] }
  const acceptanceRef = input.acceptanceRef
  if (acceptanceRef === undefined) {
    const message = '有附图时正式成文必须给出案件级 acceptance_ref：请先 verify_patent_figure 写验收、record_figure_review 签发审批，再成文'
    if (gate === 'error') throw new PatentFilingError(message, 'figure_evidence_rejected')
    return { warnings: [message] }
  }
  const caseDir = resolveCaseDir(input, options.workRoot, cwd, options.allowCasePath === true)
  if (caseDir === undefined) {
    const message = '给出 acceptance_ref 时必须能解析案卷目录：请传 caseId 并配置 workbenchCaseRoot，或在案卷目录内调用'
    if (gate === 'error') throw new PatentFilingError(message, 'invalid_tool_input')
    return { warnings: [message] }
  }
  const providers = options.figureCapabilities?.()
  if (providers === undefined) {
    const message = `附图证据门禁：部署未发布 patentFigureCapabilities，验收 ${acceptanceRef} 无法重算`
    if (gate === 'error') throw new PatentFilingError(message, 'setup_required')
    return { warnings: [message] }
  }
  return resolveFigureEvidenceWithProviders({
    figures: input.content.figures,
    acceptanceRef,
    gate,
    caseDir,
    providers,
    signal,
  })
}

/**
 * Evaluate all figures and case-level checks with already-resolved figure capabilities.
 * The caller supplies exact figure source paths and accepts the provider's storage
 * scope: legacy callers pass the resolved case directory, while managed callers pass
 * providers bound to a `CaseToolScope` and no case directory.
 * @param request - Exact figure paths, acceptance ref, gate, provider set, and cancellation.
 * @returns All figure evidence summaries, source bindings, and warnings.
 */
export async function resolveFigureEvidenceWithProviders(request: {
  readonly figures: readonly string[]
  readonly acceptanceRef: string
  readonly gate: Exclude<FigureEvidenceGate, 'off'>
  readonly caseDir: string
  readonly providers: FigureCapabilityProviders
  readonly signal: AbortSignal
}): Promise<FigureEvidenceOutcome> {
  const { figures, acceptanceRef, gate, caseDir, providers, signal } = request
  const summaries: FigureEvidenceSummary[] = []
  const bindings: FigureEvidenceBinding[] = []
  const warnings: string[] = []
  let acceptance: FigureAcceptanceFile | undefined
  for (let figureNumber = 1; figureNumber <= figures.length; figureNumber += 1) {
    const outcome = await evaluateFigureEvidence({
      caseDir,
      acceptanceRef,
      figureNumber,
      sourcePaths: figures,
      gate,
      providers,
      signal,
    })
    if (outcome.summary !== undefined) summaries.push(outcome.summary)
    if (outcome.binding !== undefined) bindings.push(outcome.binding)
    warnings.push(...outcome.warnings)
    if (acceptance === undefined && outcome.acceptance !== undefined) acceptance = outcome.acceptance
  }
  // basic 降级门只保证 renderCheck+deliveryReview；legacy v1 无结构化图面标号，无法评估案级检查。
  const caseVerifier = providers.caseChecks
  if (caseVerifier === undefined) {
    const message = `附图证据门禁：部署未发布 patentFigureCapabilities.caseChecks，验收 ${acceptanceRef} 无法重算案级检查`
    if (gate === 'error') throw new PatentFilingError(message, 'setup_required')
    warnings.push(message)
  } else if (acceptance !== undefined) {
    signal.throwIfAborted()
    let caseResult
    try {
      caseResult = await caseVerifier.verify({
        caseDir,
        acceptanceRef,
        acceptance,
      })
    } catch (error) {
      return evidenceFailure(gate, '附图案级检查重算失败', error)
    }
    const caseIssues = caseResult.issues.length > 0 || caseResult.consistent
      ? caseResult.issues
      : [{
        code: 'content-mismatch' as const,
        check: 'case-checks',
        message: '按验收文件与图面事实重算的案级检查与验收记录不一致',
      }]
    for (const issue of caseIssues) {
      warnings.push(`附图案级检查：${issue.check}：${issue.message}`)
    }
    if (gate === 'error' && caseIssues.length > 0) {
      throw new PatentFilingError(
        `附图案级检查未通过复核（${acceptanceRef}）：${caseIssues
          .map(issue => `${issue.check}: ${issue.message}`)
          .join('；')}`,
        'figure_evidence_rejected',
      )
    }
  }
  return {
    ...(summaries[0] === undefined ? {} : { summary: summaries[0] }),
    ...(bindings[0] === undefined ? {} : { binding: bindings[0] }),
    ...(acceptance === undefined ? {} : { acceptance }),
    summaries,
    bindings,
    warnings,
  }
}

/** 五项检查的固定顺序；与 core 的验收结构一致。 */
export const CHECK_NAMES = [
  'renderCheck',
  'annotationCheck',
  'analysisComparison',
  'reproducibilityCheck',
  'evidenceCheck',
] as const

/** basic 等级要求通过的检查名。 */
export const BASIC_CHECK_NAMES = ['renderCheck', 'deliveryReview'] as const

/** draft 等级要求通过的检查名：渲染复核、交付复核与形式合规。 */
export const DRAFT_CHECK_NAMES = ['renderCheck', 'deliveryReview', 'compliance'] as const

/**
 * 按图证据等级聚合检查状态。
 *
 * pdir 聚合五项检查，并在记录带 `deliveryReview` 时一并聚合；basic 只要求
 * renderCheck 与 deliveryReview 通过，其余三项允许未评估。draft 要求 renderCheck、
 * deliveryReview 与 compliance 通过；其中 renderCheck 若仅因 `not-measured` 未量测
 * 而未评估，仍按通过处理（报告本身保持 `not_assessed`）。缺 deliveryReview 按
 * 未评估处理，不能冒充通过。
 * @param checks - 重算后的检查集合。
 * @param grade - 图证据等级。
 * @returns 聚合后的四态。
 */
export function aggregateEvidenceChecks(checks: FigureChecks, grade: FigureEvidenceGrade): FigureCheckStatus {
  if (grade === 'basic' || grade === 'draft') {
    const names = grade === 'draft' ? DRAFT_CHECK_NAMES : BASIC_CHECK_NAMES
    const reports: (FigureCheckReport | undefined)[] = names.map(name => checks[name])
    const outcomes = names.map((name, index) => {
      const report = reports[index]
      if (grade === 'draft' && name === 'renderCheck' && report !== undefined && isNotMeasuredOnlyReport(report)) {
        return { check: name, status: 'passed' as const }
      }
      return { check: name, status: report?.status ?? 'not_assessed' }
    })
    return aggregateFigureStatus(outcomes, reports.flatMap(report => report?.findings ?? []))
  }
  const reports: readonly (readonly [string, FigureCheckReport])[] = [
    ...CHECK_NAMES.map(name => [name, checks[name]] as const),
    ...(checks.deliveryReview === undefined ? [] : [['deliveryReview', checks.deliveryReview] as const]),
  ]
  return aggregateFigureStatus(
    reports.map(([name, report]) => ({ check: name, status: report.status })),
    reports.flatMap(([, report]) => report.findings),
  )
}

/**
 * 给单图复核事项补充图号与可读前缀，避免多图错误无法定位具体图。
 * @param issue - 原始复核事项。
 * @param figureNumber - 该事项所属图号。
 * @returns 带图号与消息前缀的事项。
 */
function localizeFigureIssue(issue: FigureVerificationIssue, figureNumber: number): FigureVerificationIssue {
  const prefix = `图 ${String(figureNumber)}：`
  return {
    ...issue,
    figureNumber,
    message: issue.message.startsWith(prefix) ? issue.message : `${prefix}${issue.message}`,
  }
}

/**
 * 按 artifact 图号定位源图并核对字节哈希。
 *
 * SVG 只认 artifact 的 delivered 摘要；位图只认 `rasterSha256`，没有记录时记
 * `not_assessed`，不把“无法核对”当成通过。
 * @param sourcePath - 草案中该图号对应的源图。
 * @param artifact - 验收记录指向的 artifact。
 * @returns 绑定信息或一条复核事项。
 */
async function bindSourceFigure(
  sourcePath: string | undefined,
  artifact: VersionedDrawingArtifact,
): Promise<{
  readonly binding?: Omit<FigureEvidenceBinding, 'acceptanceRef' | 'artifactRef' | 'artifact' | 'recordDigest'>
  readonly issue?: FigureVerificationIssue
}> {
  const figureIndex = artifact.figureNumber - 1
  if (sourcePath === undefined) {
    return {
      issue: {
        code: 'content-mismatch',
        check: 'figure-source',
        message: `验收图 ${String(artifact.figureNumber)} 在草案中没有对应附图`,
      },
    }
  }
  let sourceSha256: string
  try {
    sourceSha256 = createHash('sha256').update(await readFigureFileBounded(sourcePath)).digest('hex')
  } catch (error) {
    return {
      issue: {
        code: 'content-mismatch',
        check: 'figure-source',
        message: `无法读取草案附图 ${sourcePath}：${error instanceof Error ? error.message : /* v8 ignore next -- readFigureFileBounded 只以 Error 拒绝 */ String(error)}`,
      },
    }
  }
  const sourceKind = extname(sourcePath).toLowerCase() === '.svg' ? 'svg' : 'raster'
  const expected = sourceKind === 'svg'
    ? [artifact.chain.deliveredSvgSha256]
    : artifact.chain.rasterSha256 === undefined ? [] : [artifact.chain.rasterSha256]
  if (expected.length === 0) {
    return {
      issue: {
        code: 'not-assessed',
        check: 'figure-source',
        message: `草案附图 ${sourcePath} 是位图，artifact 未记录 rasterSha256，无法核对源图`,
      },
    }
  }
  if (!expected.includes(sourceSha256)) {
    return {
      issue: {
        code: 'content-mismatch',
        check: 'figure-source',
        message: `草案附图 ${sourcePath} 的 sha256 ${sourceSha256} 与 artifact 记录的 ${expected.join(' / ')} 不一致`,
      },
    }
  }
  return { binding: { figureIndex, sourcePath, sourceSha256, sourceKind } }
}

/**
 * `pdir` 等级只接受带可重算输入的 PDIR v2 artifact。
 *
 * `geometryContent` 或 `supportingEvidence` 至少有一项，重检才有原始证据；两者
 * 都缺的 v2 只能作为影子记录。legacy v1 制品只能通过显式 `basic` 等级的受控
 * 基础证据链成文。
 * @param artifact - 验收记录指向的 artifact。
 * @throws PatentFilingError 制品是 v1，或 v2 没有可重读证据。
 */
function requireFormalPdirArtifact(artifact: VersionedDrawingArtifact): void {
  if (artifact.version !== 2) {
    throw new PatentFilingError(
      'pdir 等级只接受 PDIR v2 artifact；收到 legacy v1。legacy 制品只能通过 basic 等级验收与成文。',
      'figure_evidence_rejected',
    )
  }
  if (artifact.geometryContent === undefined && artifact.supportingEvidence.length === 0) {
    throw new PatentFilingError(
      'pdir 等级要求 PDIR v2 artifact 带有 geometryContent 或 supportingEvidence，无法重算正式交付证据。',
      'figure_evidence_rejected',
    )
  }
}

/**
 * 交付审批应绑定的 artifact 摘要。
 * @param artifact - 验收记录指向的 artifact。
 * @returns `figure-delivery` 审批的期望值。
 */
export function deliveryExpectation(artifact: VersionedDrawingArtifact): ApprovalExpectation {
  return {
    scope: 'figure-delivery',
    artifactDigest: artifact.digests.artifactDigest,
    semanticDigest: artifact.version === 1
      ? artifact.digests.legacySemanticDigest
      : artifact.digests.caseSemanticDigest,
    deliveredSvgSha256: artifact.chain.deliveredSvgSha256,
  }
}

/**
 * 把审批失败归入复核事项。
 * @param error - 审批提供方抛出的异常。
 * @returns 带稳定 code 的复核事项。
 */
export function approvalIssue(error: unknown): FigureVerificationIssue {
  if (error instanceof FigureCapabilityError) {
    return { code: error.code, check: 'manual-review', message: error.message }
  }
  return {
    code: 'approval-rejected',
    check: 'manual-review',
    message: error instanceof Error ? error.message : String(error),
  }
}

/**
 * 把提供方调用失败转换成门禁结果。
 * @param gate - 门禁档位。
 * @param label - 失败环节。
 * @param error - 提供方抛出的异常。
 * @returns 门禁为 `warning` 时的提示。
 * @throws PatentFilingError 门禁为 `error` 时。
 */
function evidenceFailure(
  gate: FigureEvidenceGate,
  label: string,
  error: unknown,
): FigureEvidenceOutcome {
  const reason = error instanceof Error ? error.message : String(error)
  const message = `${label}：${reason}`
  if (gate === 'error') {
    throw new PatentFilingError(
      `附图证据未通过复核：${message}`,
      error instanceof FigureCapabilityError ? error.code : 'figure_evidence_rejected',
      { cause: error },
    )
  }
  return { warnings: [message] }
}
