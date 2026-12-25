/**
 * CAD 复核线程的纯业务动作：代理说明、授权关闭与新来源重定位。
 *
 * 所有动作都返回新线程版本并填入 `parentRevisionSha256`，不修改旧对象。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-review-thread-service
 */

import {
  assertCadReviewThread,
  cadReviewThreadDigest,
  FigureCapabilityError,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApprovalReceiptVerifier,
  CadReviewThread,
  CaseId,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import type { CadObjectAnchorRule, PatentCadSources } from './cad-source-service.ts'

const TOOL = 'cad_review_thread_service'

/** 代理可追加的处理说明；调用方不能提供状态或审批字段。 */
export type CadReviewAgentNoteInput = {
  readonly authorLabel: string
  readonly text: string
  readonly at: string
}

function invalid(message: string): never {
  throw new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

function requireValidThread(thread: CadReviewThread): void {
  try {
    assertCadReviewThread(thread)
  } catch (error) {
    invalid(error instanceof Error ? error.message : String(error))
  }
}

/**
 * 追加代理处理说明。
 *
 * 入参只取 authorLabel/text/at；运行时额外携带的 status、resolutionReceiptRef 或
 * confirmedBy 不参与结果。历史消息全部保留，`closed` 永不改回其他状态。
 * @param thread - 当前线程版本。
 * @param note - 代理说明。
 * @returns 新线程版本。
 */
export function appendAgentNote(thread: CadReviewThread, note: CadReviewAgentNoteInput): CadReviewThread {
  requireValidThread(thread)
  const next: CadReviewThread = {
    ...thread,
    status: thread.status === 'open' || thread.status === 'addressed' ? 'addressed' : thread.status,
    messages: [
      ...thread.messages,
      {
        authorRole: 'agent',
        authorLabel: note.authorLabel,
        text: note.text,
        at: note.at,
      },
    ],
    parentRevisionSha256: cadReviewThreadDigest(thread),
  }
  try {
    assertCadReviewThread(next)
  } catch (error) {
    invalid(error instanceof Error ? error.message : String(error))
  }
  return next
}

/**
 * 用宿主签发的 `evidence-confirmation` receipt 关闭线程。
 * @param input - 当前线程、可信 verifier、案件身份与 receipt 引用。
 * @returns status=closed 且绑定 resolutionReceiptRef 的新版本。
 * @throws FigureCapabilityError receipt 不可信、摘要不符或未批准时。
 */
export async function closeReviewThread(input: {
  readonly thread: CadReviewThread
  readonly caseDir: string
  readonly caseId: CaseId
  readonly receiptRef: string
  readonly approvals: ApprovalReceiptVerifier
}): Promise<CadReviewThread> {
  requireValidThread(input.thread)
  const evidenceDigest = cadReviewThreadDigest(input.thread)
  const verified = await input.approvals.verify({
    caseDir: input.caseDir,
    receiptRef: input.receiptRef,
    caseId: input.caseId,
    expected: { scope: 'evidence-confirmation', evidenceDigest },
  })
  if (verified.decision !== 'approved') {
    throw new FigureCapabilityError('approval-rejected', `复核线程关闭 receipt ${input.receiptRef} 未批准`)
  }
  const { resolutionReceiptRef: _oldReceipt, ...base } = input.thread
  const next: CadReviewThread = {
    ...base,
    status: 'closed',
    resolutionReceiptRef: input.receiptRef,
    parentRevisionSha256: evidenceDigest,
  }
  assertCadReviewThread(next)
  return next
}

/** 新来源重定位结果。 */
export type CadReviewRelocationResult = {
  readonly thread: CadReviewThread
  readonly resolved: boolean
  readonly selectedPoint3d?: readonly [number, number, number]
}

/**
 * 在新 bundle 上按 componentId/ruleId 重定位线程。
 *
 * 只有对应 `ruleId` 恰好得到一个 resolved 候选时才更新位置；ambiguous、missing、
 * not_assessed 或规则不匹配都生成 invalidated 新版本，并保留原消息与附件。
 * @param input - 当前线程、新来源版本、提供方对象/规则与可注入 CAD 门面。
 * @returns 新版本与是否唯一解析。
 */
export async function relocateThreadsForSource(input: {
  readonly thread: CadReviewThread
  readonly newBundleRef: SourceContentRef
  readonly providerId: string
  readonly cadObject: string
  readonly rule: CadObjectAnchorRule
  readonly facade: Pick<PatentCadSources, 'resolveObjects'>
  readonly newMappingRef?: SourceContentRef
  readonly newStateRef?: SourceContentRef
}): Promise<CadReviewRelocationResult> {
  requireValidThread(input.thread)
  if (input.rule.ruleId !== input.thread.ruleId) {
    invalid(`重定位规则 ${input.rule.ruleId} 与线程规则 ${input.thread.ruleId} 不一致`)
  }
  const resolution = await input.facade.resolveObjects(input.providerId, {
    bundle: input.newBundleRef,
    cadObject: input.cadObject,
    rules: [input.rule],
  })
  const matches = resolution.anchors.filter(anchor => anchor.ruleId === input.thread.ruleId)
  const uniquelyResolved = resolution.status === 'resolved' && matches.length === 1
  const selected = uniquelyResolved ? matches[0] : undefined
  const { resolutionReceiptRef: _oldResolution, ...base } = input.thread
  let status: CadReviewThread['status']
  if (selected === undefined) {
    status = 'invalidated'
  } else if (input.thread.status === 'closed' || input.thread.status === 'invalidated') {
    status = 'open'
  } else {
    status = input.thread.status
  }
  const next: CadReviewThread = {
    ...base,
    sourceBundleRef: input.newBundleRef,
    ...(input.newMappingRef === undefined ? {} : { mappingRef: input.newMappingRef }),
    ...(input.newStateRef === undefined ? {} : { stateRef: input.newStateRef }),
    status,
    ...(selected === undefined
      ? {}
      : { locationHint: { ...input.thread.locationHint, point3d: selected.point3d } }),
    parentRevisionSha256: cadReviewThreadDigest(input.thread),
  }
  assertCadReviewThread(next)
  return {
    thread: next,
    resolved: selected !== undefined,
    ...(selected === undefined ? {} : { selectedPoint3d: selected.point3d }),
  }
}
