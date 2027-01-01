/**
 * 草稿定稿交付页的证据构建（draft 证据等级）。
 *
 * 定稿工具把冻结页写成 legacy v1 制品（受控基础载体）与版本 2 验收文件：制品正文
 * 不写 PDIR，只在可重读旧输入里存冻结页 SVG 与 `draftFacts`（图面标号与图型事实），
 * 交付链的 checked/delivered 摘要都取冻结页摘要；验收记录的 `evidenceGrade` 显式标
 * `draft`，保存渲染复核、交付复核与形式合规三项检查及案级检查。成文时证据门按 draft
 * 等级重算这三项，预检从同一份 `draftFacts` 取图面分析与标号表。
 * @module @deepseek-ai/dsh-patent-tools/figure/draft-delivery
 */

import { mkdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  canonicalJson,
  contentDigest,
  FigureCapabilityError,
  parseDrawingArtifactJson,
  parseFigureAcceptanceJson,
  readDrawingArtifactVersion,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  FigureAcceptanceFile,
  FigureCheckReport,
  FigureId,
  FigureReviewCriteria,
  PatentType,
  SourceContentRef,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact, putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { buildFigureAcceptanceFile, buildFigureFormChecks, writeFigureAcceptanceFile } from './acceptance.ts'
import { evaluateCaseReview } from './case-checks.ts'
import { collectCaseReviewFigures } from './case-facts.ts'
import { checkFigureDelivery } from './delivery-review.ts'
import { DRAFT_DELIVERY_RULE_VERSION, deriveDraftFigureFacts, draftComplianceReport } from './draft-evidence.ts'
import type { DraftComplianceFacts, DraftFigureFacts } from './draft-evidence.ts'
import type { FigureDraft, FigureDraftInput } from './draft.ts'
import { buildLegacyDrawingArtifact, serializeLegacyArtifact, parseLegacyArtifactJson as parseLegacyFromCore } from './artifact.ts'
import { DRAWING_TYPE_REGISTRY_VERSION } from './registry.ts'
import { checkFigureRendering } from './render-check.ts'
import type { RenderCheckReport } from './render-check.ts'

/** 交付复核目标法域（与验收复核判据同词表）。 */
type FigureReviewOffice = NonNullable<NonNullable<FigureReviewCriteria['delivery']>['office']>

/** 验收记录保存的渲染复核判据。 */
type DraftRenderCriteria = NonNullable<FigureReviewCriteria['render']>

/** 草稿定稿证据的检查评估输入。 */
export type DraftDeliveryEvaluationInput = {
  /** 待定稿的草稿状态。 */
  readonly draft: FigureDraft
  /** 草稿的结构化输入。 */
  readonly figureInput: FigureDraftInput
  /** 冻结页 SVG 文本。 */
  readonly pageSvg: string
  /** 目标法域。 */
  readonly office: FigureReviewOffice
  /** 申请类型。 */
  readonly patentType: PatentType
  /** 形式合规的部署阈值与渲染上下文。 */
  readonly compliance?: DraftComplianceFacts | undefined
  /** 渲染复核判据；与草稿渲染时保存的判据一致。 */
  readonly renderCriteria?: DraftRenderCriteria | undefined
}

/** 草稿定稿证据的检查评估结果；定稿准入与验收写盘共用同一份结果。 */
export type DraftDeliveryEvaluation = {
  /** 随 legacy 旧输入持久化的图面事实。 */
  readonly draftFacts: DraftFigureFacts
  /** 写入验收记录的渲染复核判据。 */
  readonly renderCriteria: DraftRenderCriteria
  /** 渲染复核原始报告。 */
  readonly renderReport: RenderCheckReport
  /** 交付复核报告。 */
  readonly deliveryReview: FigureCheckReport
  /** 形式合规报告。 */
  readonly compliance: FigureCheckReport
  /** 阻断级发现说明；任一非空项要求代理人审批或拒绝定稿。 */
  readonly blockingFindings: readonly string[]
}

/** 草稿定稿证据的输入。 */
export type DraftDeliveryBuildInput = {
  /** 案卷目录（绝对路径）。 */
  readonly caseDir: string
  /** 待定稿的草稿状态（已校验）。 */
  readonly draft: FigureDraft
  /** 冻结页 SVG 文本（已核对摘要与草稿记录一致）。 */
  readonly pageSvg: string
  /** 冻结页摘要（等于草稿 `svgDigest`）。 */
  readonly pageDigest: string
  /** 目标法域。 */
  readonly office: FigureReviewOffice
  /** 申请类型。 */
  readonly patentType: PatentType
  /** 冻结文件的输出目录。 */
  readonly frozenDir: string
  /** 上一版案件级验收文件引用；给出时把本图记录合并进该文件。 */
  readonly parentAcceptanceRef?: string
  /** 本次定稿的检查评估结果；由定稿工具在审批前算出后传入。 */
  readonly evaluation: DraftDeliveryEvaluation
}

/** 草稿定稿证据的产物引用与路径。 */
export type DraftDeliveryBuildResult = {
  /** 冻结页路径。 */
  readonly frozenPagePath: string
  /** 可重读旧输入路径。 */
  readonly inputPath: string
  /** 验收文件可读副本路径。 */
  readonly acceptanceCopyPath: string
  /** 写入内容寻址存储的 `drawing_artifact@…` 引用。 */
  readonly artifactRef: string
  /** 制品摘要（供交付审批绑定）。 */
  readonly artifactDigest: string
  /** 旧输入语义摘要（供交付审批绑定）。 */
  readonly semanticDigest: string
  /** 冻结页摘要（供交付审批绑定）。 */
  readonly deliveredSvgSha256: string
  /** 写入内容寻址存储的 `figure_acceptance@…` 引用。 */
  readonly acceptanceRef: string
  /** 验收文件（含 draft 证据等级与三项检查）。 */
  readonly acceptance: FigureAcceptanceFile
}

/**
 * 读取按版本分派的已存制品。
 * @param caseDir - 案卷目录。
 * @param ref - `drawing_artifact@…` 引用。
 * @returns 已解析制品。
 * @throws FigureCapabilityError 制品 JSON 不是对象（`content-mismatch`）；其余解析错误原样抛出。
 */
export async function loadCaseArtifact(caseDir: string, ref: string): Promise<VersionedDrawingArtifact> {
  const loaded = await getArtifact(caseDir, ref)
  const parsed: unknown = JSON.parse(loaded.text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new FigureCapabilityError('content-mismatch', `制品 ${ref} 必须是 JSON 对象`)
  }
  const version = readDrawingArtifactVersion(parsed)
  if (version === 2) return parseDrawingArtifactJson(loaded.text)
  return parseLegacyFromCore(loaded.text)
}

/**
 * 汇总三类草稿检查中的阻断级发现。
 * @param renderReport - 渲染复核原始报告。
 * @param deliveryReview - 交付复核报告。
 * @param compliance - 形式合规报告。
 * @returns 阻断级发现说明；提示级与 `not-measured` 降级不计入。
 */
export function collectBlockingFindings(
  renderReport: RenderCheckReport,
  deliveryReview: FigureCheckReport,
  compliance: FigureCheckReport,
): readonly string[] {
  const findings: string[] = []
  for (const finding of renderReport.findings) {
    if (finding.check === 'not-measured' || finding.advisory === true) continue
    findings.push(`${finding.check}：${finding.message}`)
  }
  for (const finding of deliveryReview.findings) {
    if (finding.severity === 'blocking') findings.push(`${finding.check}：${finding.message}`)
  }
  for (const finding of compliance.findings) {
    if (finding.severity === 'blocking') findings.push(`${finding.check}：${finding.message}`)
  }
  return findings
}

/**
 * 评估草稿定稿的三类检查：按草稿渲染判据重算渲染复核，并计算交付复核与形式合规。
 *
 * 定稿工具先用结果中的阻断级发现决定是否需要代理人审批，再把同一份结果写入验收
 * 记录，保证准入判断与冻结证据来自同一次重算。
 * @param input - 草稿、冻结页、法域、申请类型与渲染判据。
 * @returns 图面事实、判据、三份检查报告与阻断级发现。
 */
export function evaluateDraftDelivery(input: DraftDeliveryEvaluationInput): DraftDeliveryEvaluation {
  const draftFacts = deriveDraftFigureFacts({
    figureNumber: input.draft.figureNumber,
    typeId: input.draft.typeId,
    applicationType: input.patentType,
    figureInput: input.figureInput,
    compliance: input.compliance,
  })
  const renderCriteria: DraftRenderCriteria = {
    ...(input.renderCriteria?.textClearanceMm === undefined ? {} : { textClearanceMm: input.renderCriteria.textClearanceMm }),
    ...(input.renderCriteria?.minFontMm === undefined ? {} : { minFontMm: input.renderCriteria.minFontMm }),
    ...(input.renderCriteria?.labelGapMm === undefined ? {} : { labelGapMm: input.renderCriteria.labelGapMm }),
    ...(input.renderCriteria?.labelGapToleranceMm === undefined
      ? {}
      : { labelGapToleranceMm: input.renderCriteria.labelGapToleranceMm }),
  }
  const renderReport = checkFigureRendering(input.pageSvg, renderCriteria)
  const deliveryReview = buildFigureFormChecks(
    checkFigureDelivery(input.pageSvg, { office: input.office, patentType: input.patentType }),
    true,
  ).deliveryReview
  const compliance = draftComplianceReport({ svg: input.pageSvg, facts: draftFacts, office: input.office })
  return {
    draftFacts,
    renderCriteria,
    renderReport,
    deliveryReview,
    compliance,
    blockingFindings: collectBlockingFindings(renderReport, deliveryReview, compliance),
  }
}

/**
 * 构建草稿定稿交付证据：冻结页、legacy 制品、验收文件与案级检查。
 *
 * 冻结页与输入写入 `frozenDir` 且不被后续修订覆盖；制品与验收文件都写入案卷内容
 * 寻址存储。验收记录的 `manualReview` 保持 `pending`，交付审批仍由
 * `record_figure_review(figure-delivery)` 签发 receipt 写回。
 * @param input - 案卷、草稿、冻结页、法域与申请类型。
 * @returns 引用、路径与验收文件。
 */
export async function buildDraftPageEvidence(input: DraftDeliveryBuildInput): Promise<DraftDeliveryBuildResult> {
  const { caseDir, draft, pageSvg, pageDigest, office, patentType, evaluation } = input
  await mkdir(input.frozenDir, { recursive: true })
  const stem = `fig-${String(draft.figureNumber)}-rev-${String(draft.revision)}`
  const frozenPagePath = join(input.frozenDir, `${stem}.svg`)
  await writeFileAtomic(frozenPagePath, pageSvg, { mode: 0o644 })

  const legacyInputText = canonicalJson({ svg: pageSvg, draftFacts: evaluation.draftFacts })
  const inputPath = join(input.frozenDir, `${stem}.input.json`)
  await writeFileAtomic(inputPath, legacyInputText, { mode: 0o644 })
  const inputContent: SourceContentRef = {
    ref: relative(caseDir, inputPath),
    sha256: sha256Hex(legacyInputText),
    mediaType: 'application/json',
  }

  const artifact = buildLegacyDrawingArtifact({
    caseId: draft.caseId,
    figureId: brandString<FigureId>(`fig-${String(draft.figureNumber)}`),
    figureNumber: draft.figureNumber,
    inputContent,
    typeRef: {
      id: draft.typeId,
      version: 1,
      registryVersion: DRAWING_TYPE_REGISTRY_VERSION,
      digest: contentDigest({ id: draft.typeId, registryVersion: DRAWING_TYPE_REGISTRY_VERSION }),
    },
    styleRef: { id: 'draft-page', version: 1, digest: contentDigest({ office }), chain: [], overrides: [] },
    engine: {
      renderer: 'svg-emitter',
      version: 'draft-page-1',
      environment: { fontFiles: [], platform: process.platform },
    },
    figureSourceDigest: contentDigest({ figureNumber: draft.figureNumber, typeId: draft.typeId, inputSha256: inputContent.sha256 }),
    configDigest: contentDigest({ office, patentType }),
    ruleVersion: DRAFT_DELIVERY_RULE_VERSION,
    checkedSvgSha256: pageDigest,
    deliveredSvgSha256: pageDigest,
  })
  const serialized = serializeLegacyArtifact(artifact)
  const storedArtifact = await putContentAddressed(caseDir, 'drawing_artifact', serialized.text)
  /* v8 ignore next 3 -- putContentAddressed 的引用与 serializeLegacyArtifact 同源计算，失配只来自实现缺陷。 */
  if (storedArtifact.ref !== serialized.ref) {
    throw new FigureCapabilityError('content-mismatch', `制品引用不一致：${serialized.ref} / ${storedArtifact.ref}`)
  }

  const reviewCriteria = { render: evaluation.renderCriteria, delivery: { office, patentType } } as const

  let parent: FigureAcceptanceFile | undefined
  if (input.parentAcceptanceRef !== undefined) {
    parent = parseFigureAcceptanceJson((await getArtifact(caseDir, input.parentAcceptanceRef)).text)
  }
  const artifactRefs = new Set<string>([storedArtifact.ref])
  if (parent !== undefined) {
    for (const record of parent.figures) artifactRefs.add(record.artifactRef)
  }
  const caseArtifacts: VersionedDrawingArtifact[] = []
  for (const ref of artifactRefs) {
    caseArtifacts.push(ref === storedArtifact.ref ? artifact : await loadCaseArtifact(caseDir, ref))
  }
  const collected = await collectCaseReviewFigures(caseDir, caseArtifacts)
  const computed = evaluateCaseReview({
    bindings: parent?.case.claimBindings ?? [],
    figures: collected.figures,
  })

  const acceptance = buildFigureAcceptanceFile({
    artifact,
    renderReport: evaluation.renderReport,
    formChecks: { deliveryReview: evaluation.deliveryReview, compliance: evaluation.compliance },
    generatedBy: { tool: 'finalize_patent_figure', version: '1' },
    reviewCriteria,
    evidenceGrade: 'draft',
    applicationType: patentType,
    caseChecks: computed.checks,
    claimBindings: computed.bindings,
    ...(parent === undefined ? {} : { parent }),
  })
  const storedAcceptance = await putContentAddressed(caseDir, 'figure_acceptance', canonicalJson(acceptance))
  const acceptanceCopyPath = join(input.frozenDir, `${stem}.figure-acceptance.json`)
  await writeFigureAcceptanceFile(acceptanceCopyPath, acceptance)

  return {
    frozenPagePath,
    inputPath,
    acceptanceCopyPath,
    artifactRef: storedArtifact.ref,
    artifactDigest: artifact.digests.artifactDigest,
    semanticDigest: artifact.digests.legacySemanticDigest,
    deliveredSvgSha256: pageDigest,
    acceptanceRef: storedAcceptance.ref,
    acceptance,
  }
}
