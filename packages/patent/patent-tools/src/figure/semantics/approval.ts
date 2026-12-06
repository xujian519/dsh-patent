/**
 * PDIR 语义审批门禁：把 `figure-semantic` receipt 校验后写成 PDIR 的
 * `semanticConfirmation`。
 *
 * 审批只由宿主签发并保存在可信存储；本模块通过注入的
 * `ApprovalReceiptVerifier` 按引用读取，不自行信任 PDIR 或模型给出的字段。
 * 摘要取 `caseSemanticDigest`，规划或交付审批都不能替代它。确认一旦写入，
 * 任何部件、关系、标号、视图或载荷变化都会使旧确认失效；写入另一份确认必须
 * 先显式移除旧值，避免静默覆盖。
 * @module @deepseek-ai/dsh-patent-tools/figure/semantics/approval
 */

import type {
  ApprovalReceiptVerifier,
  PdirDocument,
  PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import { caseSemanticDigest } from '../pdir/expectation.ts'

/** PDIR 文档中已校验的语义确认；确认只由本模块的校验入口写入。 */
export type SemanticConfirmation = NonNullable<PdirDocument['semanticConfirmation']>

/** 语义审批不可用。 */
export type SemanticApprovalErrorCode =
  | 'shape-invalid'
  | 'approval-missing'
  | 'digest-mismatch'
  | 'confirmation-conflict'

/** 语义审批引用、确认或摘要不一致。 */
export class SemanticApprovalError extends Error {
  /** 稳定错误分类。 */
  readonly code: SemanticApprovalErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: SemanticApprovalErrorCode, message: string) {
    super(message)
    this.name = 'SemanticApprovalError'
    this.code = code
  }
}

/** 可信存储中的审批信封引用语法。 */
const RECEIPT_REF_PATTERN = /^figure_review@[0-9a-f]{64}$/

/** 校验 `figure-semantic` receipt 所需的部署能力与引用。 */
export type SemanticApprovalRequest = {
  /** 案件根目录；提供方从该目录的可信存储读取信封。 */
  readonly caseDir: string
  /** `figure_review@<完整 64 位 sha256>`。 */
  readonly receiptRef: string
  /** 宿主签发的审批校验提供方。 */
  readonly approvals: ApprovalReceiptVerifier
}

/**
 * 校验一份 `figure-semantic` receipt 覆盖当前 PDIR 的案件语义摘要。
 *
 * 只返回可写入 `semanticConfirmation` 的确认，不修改输入 PDIR。签发方、案件、
 * scope、摘要与结论全部由提供方校验；本函数额外要求提供方回传的引用与请求一致。
 * @param pdir - 案件级 PDIR-S。
 * @param request - 可信校验提供方、案件目录与 receipt 引用。
 * @returns 绑定当前 `caseSemanticDigest` 的确认。
 * @throws SemanticApprovalError 引用格式错误或提供方回传的引用不一致。
 * @throws FigureCapabilityError 审批不可读、签发方不可信、案件或摘要不符，或结论为拒绝。
 */
export async function verifySemanticApproval(
  pdir: PdirSemantic,
  request: SemanticApprovalRequest,
): Promise<SemanticConfirmation> {
  if (!RECEIPT_REF_PATTERN.test(request.receiptRef)) {
    throw new SemanticApprovalError(
      'shape-invalid',
      `语义审批引用必须是 figure_review@<64 位摘要>：${request.receiptRef}`,
    )
  }
  const semanticDigest = caseSemanticDigest(pdir)
  const verified = await request.approvals.verify({
    caseDir: request.caseDir,
    receiptRef: request.receiptRef,
    caseId: pdir.document.caseId,
    expected: { scope: 'figure-semantic', semanticDigest },
  })
  if (verified.receiptRef !== request.receiptRef) {
    throw new SemanticApprovalError(
      'shape-invalid',
      `审批提供方回传的引用 ${verified.receiptRef} 与请求 ${request.receiptRef} 不一致`,
    )
  }
  return { status: 'approved', semanticDigest, approvalReceiptRef: verified.receiptRef }
}

/**
 * 校验语义审批并把确认写入一份新的 PDIR。
 *
 * 已有确认与本次校验结果完全一致时原样返回输入；摘要或引用不同则拒绝，
 * 调用方必须先显式移除旧确认，避免把过期审批静默替换成新审批。
 * @param pdir - 案件级 PDIR-S；不会被修改。
 * @param request - 可信校验提供方、案件目录与 receipt 引用。
 * @returns 带 `semanticConfirmation` 的 PDIR。
 * @throws SemanticApprovalError 引用格式错误、已有确认冲突或提供方引用不一致。
 * @throws FigureCapabilityError 审批不可读、签发方不可信、案件或摘要不符，或结论为拒绝。
 */
export async function approveSemanticPdir(
  pdir: PdirSemantic,
  request: SemanticApprovalRequest,
): Promise<PdirSemantic> {
  const confirmation = await verifySemanticApproval(pdir, request)
  const existing = pdir.document.semanticConfirmation
  if (existing !== undefined) {
    if (
      existing.semanticDigest !== confirmation.semanticDigest
      || existing.approvalReceiptRef !== confirmation.approvalReceiptRef
    ) {
      throw new SemanticApprovalError(
        'confirmation-conflict',
        'PDIR 已带有另一份语义确认；摘要变化后必须显式移除旧确认再重新审批',
      )
    }
    return pdir
  }
  return {
    ...pdir,
    document: { ...pdir.document, semanticConfirmation: confirmation },
  }
}

/** 本地语义确认检查的判别结果。 */
type SemanticApprovalState =
  | { readonly ok: true; readonly confirmation: SemanticConfirmation }
  | { readonly ok: false; readonly error: SemanticApprovalError }

/**
 * 对 PDIR 的语义确认做本地一致性检查。
 * @param pdir - 案件级 PDIR-S。
 * @returns 通过时的确认；失败时的具体原因。
 */
function semanticApprovalState(pdir: PdirSemantic): SemanticApprovalState {
  const confirmation = pdir.document.semanticConfirmation
  if (confirmation === undefined) {
    return { ok: false, error: new SemanticApprovalError(
      'approval-missing',
      'PDIR 尚未取得 figure-semantic 审批；未审批的语义不得进入渲染',
    ) }
  }
  if (!RECEIPT_REF_PATTERN.test(confirmation.approvalReceiptRef)) {
    return { ok: false, error: new SemanticApprovalError(
      'shape-invalid',
      `semanticConfirmation.approvalReceiptRef 必须是 figure_review@<64 位摘要>：${confirmation.approvalReceiptRef}`,
    ) }
  }
  const semanticDigest = caseSemanticDigest(pdir)
  if (confirmation.semanticDigest !== semanticDigest) {
    return { ok: false, error: new SemanticApprovalError(
      'digest-mismatch',
      `语义确认绑定 ${confirmation.semanticDigest}，当前 PDIR 为 ${semanticDigest}；审批已过期`,
    ) }
  }
  return { ok: true, confirmation }
}

/**
 * 返回语义确认的本地一致性问题，供需要把失败写成发现的调用方使用。
 *
 * 与 {@link assertSemanticApproved} 共用同一套检查；本函数不抛错，调用方决定
 * 是按通路降为 `advisory` 还是阻断。
 * @param pdir - 案件级 PDIR-S。
 * @returns 缺少确认、引用格式错误或摘要过期时的错误；通过时为 `undefined`。
 */
export function findSemanticApprovalProblem(pdir: PdirSemantic): SemanticApprovalError | undefined {
  const state = semanticApprovalState(pdir)
  return state.ok ? undefined : state.error
}

/**
 * 读取并校验 PDIR 的语义确认；渲染与制品构造在出图前调用。
 *
 * 只做本地一致性检查，不重新读取审批信封；可信校验必须经
 * {@link verifySemanticApproval} 或 {@link approveSemanticPdir} 完成。
 * @param pdir - 案件级 PDIR-S。
 * @returns 与当前案件语义摘要一致的确认。
 * @throws SemanticApprovalError 缺少确认、引用格式错误或摘要已失效。
 */
export function assertSemanticApproved(pdir: PdirSemantic): SemanticConfirmation {
  const state = semanticApprovalState(pdir)
  if (!state.ok) throw state.error
  return state.confirmation
}
