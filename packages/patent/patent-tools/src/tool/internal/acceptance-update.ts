/** Update a figure acceptance file's delivery receipt through a scoped or legacy target. */

import { readFile } from 'node:fs/promises'
import { canonicalJson, figureAcceptanceRef, parseFigureAcceptanceJson } from '@deepseek-ai/dsh-patent-core'
import type { ScopedArtifactStore } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../../error.ts'
import { applyApprovalReceipt, writeFigureAcceptanceFile } from '../../figure/acceptance.ts'
import { resolveAcceptancePath } from './acceptance-path.ts'

/** Fields consumed from the review input while updating one figure record. */
export type AcceptanceUpdateArgs = {
  readonly figure_number?: number
  readonly note?: string
}

/** Resolved acceptance update returned to the review tool. */
export type AcceptanceUpdateResult = {
  readonly ref: string
  readonly path?: string
  readonly recordDigest: string
  readonly approvalReceiptRef: string
}

type DeliveryAcceptanceTarget = {
  readonly acceptanceOut?: string
  readonly acceptanceRef?: string
}

type AcceptanceUpdateInput =
  | { readonly kind: 'ref'; readonly store: ScopedArtifactStore; readonly ref: string }
  | { readonly kind: 'file'; readonly store: ScopedArtifactStore; readonly path: string }

/**
 * Update an acceptance record already present in a scoped or legacy artifact store.
 * @param args - Review figure selection and optional note.
 * @param store - Bound artifact port.
 * @param ref - Content-addressed `figure_acceptance@` reference.
 * @param receiptRef - Newly issued `figure_review@` reference.
 * @param expectedArtifactDigest - Delivery receipt's bound artifact digest.
 * @returns New acceptance reference and record digest.
 */
export async function updateAcceptanceRef(
  args: AcceptanceUpdateArgs,
  store: ScopedArtifactStore,
  ref: string,
  receiptRef: string,
  expectedArtifactDigest: string,
): Promise<AcceptanceUpdateResult> {
  return updateAcceptance(args, { kind: 'ref', store, ref }, receiptRef, expectedArtifactDigest)
}

/**
 * Update a legacy acceptance copy or stored reference and refresh its content digest.
 * @param args - Review figure selection and optional note.
 * @param target - Legacy request carrying `acceptanceOut` or `acceptanceRef`.
 * @param cwd - Workspace path base for a readable copy.
 * @param caseDir - Confined legacy case directory.
 * @param store - Bound artifact port for the legacy case.
 * @param receiptRef - Newly issued `figure_review@` reference.
 * @param expectedArtifactDigest - Delivery receipt's bound artifact digest.
 * @returns New acceptance reference and optional copy path.
 */
export async function updateLegacyAcceptance(
  args: AcceptanceUpdateArgs,
  target: DeliveryAcceptanceTarget,
  cwd: string,
  caseDir: string,
  store: ScopedArtifactStore,
  receiptRef: string,
  expectedArtifactDigest: string,
): Promise<AcceptanceUpdateResult> {
  if (target.acceptanceRef !== undefined) {
    return updateAcceptance(args, { kind: 'ref', store, ref: target.acceptanceRef }, receiptRef, expectedArtifactDigest)
  }
  /* v8 ignore next -- prepareReview 要求 delivery 请求至少给出 acceptanceOut 或 acceptanceRef。 */
  if (target.acceptanceOut === undefined) throw /* plain-error: prepareReview requires an acceptance output or reference. */ new Error('unreachable')
  const path = resolveAcceptancePath(target.acceptanceOut, cwd, caseDir, 'record_figure_review')
  return updateAcceptance(args, { kind: 'file', store, path }, receiptRef, expectedArtifactDigest)
}

async function updateAcceptance(
  args: AcceptanceUpdateArgs,
  input: AcceptanceUpdateInput,
  receiptRef: string,
  expectedArtifactDigest: string,
): Promise<AcceptanceUpdateResult> {
  let text: string
  let path: string | undefined
  if (input.kind === 'ref') {
    try {
      text = (await input.store.getArtifact(input.ref)).text
    } catch (error) {
      throw new PatentToolError(
        'invalid_tool_input',
        `读取验收文件 ${input.ref} 失败：${errorMessage(error)}`,
        { tool: 'record_figure_review' },
      )
    }
  } else {
    path = input.path
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      throw new PatentToolError(
        'file_not_found',
        `读取验收文件 ${path} 失败：${errorMessage(error)}`,
        { tool: 'record_figure_review' },
      )
    }
  }
  let updated
  try {
    const file = parseFigureAcceptanceJson(text)
    updated = applyApprovalReceipt({
      file,
      approvalReceiptRef: receiptRef,
      ...(args.figure_number === undefined ? {} : { figureNumber: args.figure_number }),
      ...(args.note === undefined ? {} : { note: args.note }),
      expectedArtifactDigest,
    })
  } catch (error) {
    /* v8 ignore next -- ref 与 file 分支均确定了可见位置 */
    const where = path ?? (input.kind === 'ref' ? input.ref : '')
    throw new PatentToolError(
      'invalid_tool_input',
      `验收文件 ${where} 无法写入审批引用：${errorMessage(error)}`,
      { tool: 'record_figure_review' },
    )
  }
  const ref = figureAcceptanceRef(updated)
  let stored
  try {
    stored = await input.store.putContentAddressed('figure_acceptance', canonicalJson(updated))
  } catch (error) {
    /* v8 ignore next 5 -- 制品存储只以 Error 拒绝；失败统一归入 tool_execution_failed */
    throw new PatentToolError(
      'tool_execution_failed',
      /* v8 ignore next -- 制品存储只以 Error 拒绝。 */
      `验收文件写入内容寻址存储失败：${error instanceof Error ? error.message : String(error)}`,
      { tool: 'record_figure_review' },
    )
  }
  /* v8 ignore next -- figureAcceptanceRef 与内容寻址存储使用同一 canonical JSON 摘要。 */
  if (stored.ref !== ref) {
    throw new PatentToolError(
      'tool_execution_failed',
      `验收文件引用不一致：${ref} / ${stored.ref}`,
      { tool: 'record_figure_review' },
    )
  }
  if (path !== undefined) await writeFigureAcceptanceFile(path, updated)
  return {
    ref,
    ...(path === undefined ? {} : { path }),
    recordDigest: updated.recordDigest,
    approvalReceiptRef: receiptRef,
  }
}
