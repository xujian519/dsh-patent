/**
 * 标注补丁后的新 artifact：新 `artifactRef`、新 SVG 哈希与重新审批入口。
 *
 * 补丁改变 PDIR-S 的标注或名称后，旧 `semanticConfirmation` 与旧 `figure-delivery`
 * receipt 都指向旧摘要，不能复用。本模块只构造新 artifact；正式交付仍须由
 * `buildApprovedPatchedArtifact` 取得新的语义审批，再走交付审批与成文门禁。
 * @module @deepseek-ai/dsh-patent-tools/figure/annotation/artifact
 */

import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type {
  DrawingArtifact,
  PdirSemantic,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { buildDrawingArtifactV2, drawingArtifactRef } from '../artifact.ts'
import { approveSemanticPdir } from '../semantics/approval.ts'
import type { SemanticApprovalRequest } from '../semantics/approval.ts'

/** 补丁后 artifact 的输入。 */
export type PatchedArtifactInput = {
  /** 原 v2 artifact；保留案件、引擎、体例、配置与规则版本。 */
  readonly source: DrawingArtifact
  /** 补丁后的 PDIR-S；旧语义确认已被清除，或由本次重新审批写入。 */
  readonly pdir: PdirSemantic
  /** 由 Solver 产出的 canonical PDIR-G 正文。 */
  readonly geometryText: string
  /** `geometryText` 的可重读来源引用；摘要必须与正文一致。 */
  readonly geometryContent: SourceContentRef
  /** 新 artifact 的成文重检证据；至少包含新 SVG。 */
  readonly supportingEvidence: readonly SourceContentRef[]
  /** 新渲染的 `checkedSvgSha256`。 */
  readonly checkedSvgSha256: string
  /** 实际交付的 `deliveredSvgSha256`。 */
  readonly deliveredSvgSha256: string
}

/** 补丁后 artifact 错误。 */
export class PatchedArtifactError extends Error {
  /** 稳定失败分类。 */
  readonly code: 'content-mismatch'

  /**
   * @param message - 面向调用方的具体原因。
   */
  constructor(message: string) {
    super(message)
    this.name = 'PatchedArtifactError'
    this.code = 'content-mismatch'
  }
}

/**
 * 构造补丁后的新 artifact（影子或待审批版本）。
 * @param input - 原 artifact、补丁后的 PDIR、PDIR-G 与交付链哈希。
 * @returns 带新 `artifactDigest` 与新 `artifactRef` 的 v2 artifact。
 * @throws PatchedArtifactError PDIR-G 摘要不符、PDIR 案件或源图与源 artifact 不一致，
 * 或 `supportingEvidence` 不包含交付 SVG 摘要时。
 * @throws FigureArtifactError 摘要链校验不通过、语义确认已过期或源图缺失时。
 */
export function buildPatchedDrawingArtifact(input: PatchedArtifactInput): DrawingArtifact {
  if (input.pdir.document.caseId !== input.source.caseId) {
    throw new PatchedArtifactError('补丁后的 PDIR 案件与源 artifact 不一致')
  }
  if (!input.pdir.figures.some(figure => figure.id === input.source.figureId)) {
    throw new PatchedArtifactError(`补丁后的 PDIR 缺少源 artifact 的图 ${input.source.figureId}`)
  }
  if (sha256Hex(input.geometryText) !== input.geometryContent.sha256) {
    throw new PatchedArtifactError('geometryContent.sha256 与补丁后 PDIR-G 正文不符')
  }
  if (!input.supportingEvidence.some(source => source.sha256 === input.deliveredSvgSha256)) {
    throw new PatchedArtifactError('supportingEvidence 必须包含交付 SVG，且摘要与 deliveredSvgSha256 一致')
  }
  const artifact = buildDrawingArtifactV2({
    pdir: input.pdir,
    figureId: input.source.figureId,
    styleRef: input.source.styleRef,
    engine: input.source.engine,
    configDigest: input.source.digests.configDigest,
    ruleVersion: input.source.digests.ruleVersion,
    chain: {
      checkedSvgSha256: input.checkedSvgSha256,
      deliveredSvgSha256: input.deliveredSvgSha256,
    },
    geometryContent: input.geometryContent,
    supportingEvidence: input.supportingEvidence,
  })
  return artifact
}

/**
 * 构造补丁后 artifact 并重新取得语义审批。
 *
 * 这是补丁进入正式交付的唯一入口：审批通过后 `semanticConfirmation` 写入新
 * PDIR；旧 receipt 绑定的 `caseSemanticDigest` 与 `artifactDigest` 都已变化，
 * 因而不能再通过交付审批。
 * @param input - 补丁后 artifact 输入。
 * @param request - 可信审批提供方、案件目录与 receipt 引用。
 * @returns 非影子 v2 artifact。
 * @throws SemanticApprovalError 审批引用格式错误、已有语义确认冲突或提供方回传引用不一致时。
 * @throws FigureCapabilityError 审批不可读、签发方不可信或结论为拒绝时。
 * @throws FigureArtifactError 摘要链校验不通过时。
 */
export async function buildApprovedPatchedArtifact(
  input: PatchedArtifactInput,
  request: SemanticApprovalRequest,
): Promise<DrawingArtifact> {
  const pdir = await approveSemanticPdir(input.pdir, request)
  return buildPatchedDrawingArtifact({ ...input, pdir })
}

/**
 * 计算补丁后 artifact 的内容寻址引用。
 * @param artifact - 补丁后 artifact。
 * @returns `drawing_artifact@<64 位摘要>`。
 */
export function patchedArtifactRef(artifact: DrawingArtifact): string {
  return drawingArtifactRef(artifact)
}
