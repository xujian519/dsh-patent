/**
 * CAD 复核线程的不可变 JSON 制品读写。
 *
 * 每个线程修订都以 canonical JSON 写入 `cad_review_thread@<64 位摘要>`；新修订
 * 不覆盖旧对象。附件通过调用方提供的只读字节端口核对 sha256。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-review-thread-store
 */

import { createHash } from 'node:crypto'
import {
  assertCadReviewThread,
  parseCadReviewThreadJson,
  serializeCadReviewThread,
} from '@deepseek-ai/dsh-patent-core'
import type { CadReviewThread } from '@deepseek-ai/dsh-patent-core'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { getArtifact, putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../error.ts'

const TOOL = 'cad_review_thread_store'

/** 已写入或重读的线程版本。 */
export type StoredCadReviewThread = {
  readonly thread: CadReviewThread
  readonly ref: string
  readonly sha256: string
  readonly text: string
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function serializeThread(thread: CadReviewThread): string {
  try {
    return serializeCadReviewThread(thread)
  } catch (error) {
    throw new PatentToolError('invalid_tool_input', error instanceof Error ? error.message : String(error), { tool: TOOL })
  }
}

function parseStoredThread(text: string, ref: string, label: string): { readonly thread: CadReviewThread; readonly sha256: string } {
  let thread: CadReviewThread
  try {
    thread = parseCadReviewThreadJson(text)
  } catch (error) {
    throw new PatentToolError('file_conflict', `${label}无效：${ref}：${error instanceof Error ? error.message : String(error)}`, { tool: TOOL })
  }
  const parsed = /^cad_review_thread@([0-9a-f]{64})$/u.exec(ref)
  if (parsed === null || sha256(new TextEncoder().encode(text)) !== parsed[1]) {
    throw new PatentToolError('file_conflict', `${label}摘要与引用不符：${ref}`, { tool: TOOL })
  }
  return { thread, sha256: parsed[1] }
}

/**
 * 把复核线程写入 legacy 案卷的内容寻址 JSON 制品存储。
 * @param caseDir - 已授权案卷根目录。
 * @param thread - 已校验线程版本。
 * @returns 不可变制品引用、摘要与 canonical 正文。
 */
export async function saveCadReviewThread(caseDir: string, thread: CadReviewThread): Promise<StoredCadReviewThread> {
  const text = serializeThread(thread)
  const stored = await putContentAddressed(caseDir, 'cad_review_thread', text)
  return { thread, ref: stored.ref, sha256: stored.digest, text }
}

/**
 * 从 legacy 案卷重读一个线程版本。
 * @param caseDir - 已授权案卷根目录。
 * @param ref - `cad_review_thread@<64 位摘要>`。
 * @returns 已校验线程与原始正文。
 */
export async function loadCadReviewThread(caseDir: string, ref: string): Promise<StoredCadReviewThread> {
  let text: string
  try {
    text = (await getArtifact(caseDir, ref)).text
  } catch (error) {
    throw new PatentToolError('file_not_found', `CAD 复核线程不可读：${ref}：${error instanceof Error ? error.message : String(error)}`, { tool: TOOL })
  }
  const { thread, sha256: digest } = parseStoredThread(text, ref, 'CAD 复核线程')
  return { thread, ref, sha256: digest, text }
}

/**
 * 在受管作用域的制品存储中保存线程版本。
 * @param scope - 当前受管操作端口。
 * @param thread - 已校验线程版本。
 * @returns 不可变制品引用与正文。
 */
export async function saveScopedCadReviewThread(
  scope: Pick<CaseToolScope, 'artifacts'>,
  thread: CadReviewThread,
): Promise<StoredCadReviewThread> {
  const text = serializeThread(thread)
  const stored = await scope.artifacts.putContentAddressed('cad_review_thread', text)
  return { thread, ref: stored.ref, sha256: stored.digest, text }
}

/**
 * 从受管作用域读取线程版本。
 * @param scope - 当前受管操作端口。
 * @param ref - 线程制品引用。
 * @returns 已校验线程与正文。
 */
export async function loadScopedCadReviewThread(
  scope: Pick<CaseToolScope, 'artifacts'>,
  ref: string,
): Promise<StoredCadReviewThread> {
  let text: string
  try {
    text = (await scope.artifacts.getArtifact(ref)).text
  } catch (error) {
    throw new PatentToolError('file_not_found', `受管 CAD 复核线程不可读：${ref}：${error instanceof Error ? error.message : String(error)}`, { tool: TOOL })
  }
  const { thread, sha256: digest } = parseStoredThread(text, ref, '受管 CAD 复核线程')
  return { thread, ref, sha256: digest, text }
}

/**
 * 核对线程附件的实际字节摘要。
 * @param thread - 已校验线程。
 * @param read - 按附件的 `ref` 读取原始字节。
 * @returns 校验通过时不返回值。
 */
export async function verifyCadReviewThreadAttachments(
  thread: CadReviewThread,
  read: (ref: string) => Promise<Uint8Array>,
): Promise<void> {
  assertCadReviewThread(thread)
  for (const attachment of thread.attachments) {
    let bytes: Uint8Array
    try {
      bytes = await read(attachment.ref)
    } catch (error) {
      throw new PatentToolError('file_not_found', `复核附件不可读：${attachment.ref}：${error instanceof Error ? error.message : String(error)}`, { tool: TOOL })
    }
    if (sha256(bytes) !== attachment.sha256) {
      throw new PatentToolError('file_conflict', `复核附件 ${attachment.ref} 的原始字节摘要不符`, { tool: TOOL })
    }
  }
}
