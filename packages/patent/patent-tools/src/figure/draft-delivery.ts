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
  parseDrawingArtifactJson,
  parseFigureAcceptanceJson,
  readDrawingArtifactVersion,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  FigureAcceptanceFile,
  FigureId,
  FigureReviewCriteria,
  PatentType,
  SourceContentRef,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'

/** 交付复核目标法域（与验收复核判据同词表）。 */
type FigureReviewOffice = NonNullable<NonNullable<FigureReviewCriteria['delivery']>['office']>
import { getArtifact, putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { buildFigureAcceptanceFile, buildFigureFormChecks, writeFigureAcceptanceFile } from './acceptance.ts'
import { evaluateCaseReview } from './case-checks.ts'
import { collectCaseReviewFigures } from './case-facts.ts'
import { checkFigureDelivery } from './delivery-review.ts'
import { DRAFT_DELIVERY_RULE_VERSION, deriveDraftFigureFacts, draftComplianceReport, draftRenderCheckReport } from './draft-evidence.ts'
import type { DraftComplianceFacts } from './draft-evidence.ts'
import type { FigureDraft, FigureDraftInput } from './draft.ts'
import { buildLegacyDrawingArtifact, serializeLegacyArtifact, parseLegacyArtifactJson as parseLegacyFromCore } from './artifact.ts'
import { DRAWING_TYPE_REGISTRY_VERSION } from './registry.ts'
import { checkFigureRendering } from './render-check.ts'

/** 草稿定稿证据的输入。 */
export type DraftDeliveryBuildInput = {
  /** 案卷目录（绝对路径）。 */
  readonly caseDir: string
  /** 待定稿的草稿状态（已校验）。 */
  readonly draft: FigureDraft
  /** 草稿的结构化输入。 */
  readonly figureInput: FigureDraftInput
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
  /** 形式合规的部署内控阈值；随草稿事实持久化供成文复核重算。 */
  readonly compliance?: DraftComplianceFacts | undefined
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
 * @throws 制品不可读或形状不合法时原样抛出。
 */
async function loadCaseArtifact(caseDir: string, ref: string): Promise<VersionedDrawingArtifact> {
  const loaded = await getArtifact(caseDir, ref)
  const parsed: unknown = JSON.parse(loaded.text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`制品 ${ref} 必须是 JSON 对象`)
  }
  const version = readDrawingArtifactVersion(parsed)
  if (version === 2) return parseDrawingArtifactJson(loaded.text)
  return parseLegacyFromCore(loaded.text)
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
  const { caseDir, draft, pageSvg, pageDigest, office, patentType } = input
  await mkdir(input.frozenDir, { recursive: true })
  const stem = `fig-${String(draft.figureNumber)}-rev-${String(draft.revision)}`
  const frozenPagePath = join(input.frozenDir, `${stem}.svg`)
  await writeFileAtomic(frozenPagePath, pageSvg, { mode: 0o644 })

  const draftFacts = deriveDraftFigureFacts({
    figureNumber: draft.figureNumber,
    typeId: draft.typeId,
    applicationType: patentType,
    figureInput: input.figureInput,
    compliance: input.compliance,
  })
  const legacyInputText = canonicalJson({ svg: pageSvg, draftFacts })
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
  if (storedArtifact.ref !== serialized.ref) {
    throw new Error(`制品引用不一致：${serialized.ref} / ${storedArtifact.ref}`)
  }

  const reviewCriteria = { render: {}, delivery: { office, patentType } } as const
  const renderReport = checkFigureRendering(pageSvg, {})
  const delivery = buildFigureFormChecks(checkFigureDelivery(pageSvg, { office, patentType }), true)
  const compliance = draftComplianceReport({ svg: pageSvg, facts: draftFacts, office })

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
    renderReport,
    renderCheckOverride: draftRenderCheckReport(renderReport),
    formChecks: { deliveryReview: delivery.deliveryReview, compliance },
    generatedBy: { tool: 'finalize_patent_figure', version: '1' },
    reviewCriteria,
    evidenceGrade: 'draft',
    applicationType: patentType,
    caseChecks: computed.checks,
    ...(computed.bindings.length === 0 ? {} : { claimBindings: computed.bindings }),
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
