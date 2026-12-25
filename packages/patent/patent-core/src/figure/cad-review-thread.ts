/**
 * CAD 三维复核线程的不可变版本模型。
 *
 * 线程以稳定 `componentId + ruleId` 重定位；点坐标和视图点只作为提示，不把
 * `Face13` 或 `AnchorId` 当成长跨版本身份。代理说明与授权关闭分开，关闭状态
 * 必须绑定宿主签发的解析回执。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-review-thread
 */

import { isRecord } from '@deepseek-ai/dsh-value'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { canonicalJson, sha256Hex } from './digest.ts'
import type { CadSourceScope } from './cad-source.ts'
import { SOURCE_MEDIA_TYPES } from './pdir.ts'
import type { SourceContentRef } from './pdir.ts'

/** 复核线程状态。 */
export type CadReviewThreadStatus = 'open' | 'addressed' | 'closed' | 'invalidated'

/** 线程消息只能来自代理或复核者。 */
export type CadReviewMessageRole = 'agent' | 'reviewer'

/** 一条不可变复核消息。 */
export type CadReviewMessage = {
  readonly authorRole: CadReviewMessageRole
  readonly authorLabel: string
  readonly text: string
  readonly at: string
}

/** 仅用于投影的定位提示；不能替代 componentId + ruleId。 */
export type CadReviewLocationHint = {
  readonly point3d?: readonly [number, number, number]
  readonly view?: string
  readonly pointMm?: readonly [number, number]
}

/** 一个复核线程版本。 */
export type CadReviewThread = {
  readonly schemaVersion: 1
  readonly threadId: string
  readonly scope: CadSourceScope
  readonly componentId: string
  readonly ruleId: string
  readonly sourceBundleRef: SourceContentRef
  readonly mappingRef?: SourceContentRef
  readonly stateRef?: SourceContentRef
  readonly status: CadReviewThreadStatus
  readonly messages: readonly CadReviewMessage[]
  readonly attachments: readonly SourceContentRef[]
  readonly locationHint?: CadReviewLocationHint
  readonly resolutionReceiptRef?: string
  readonly parentRevisionSha256?: string
}

/** 线程错误分类。 */
export type CadReviewThreadErrorCode =
  | 'CAD_REVIEW_THREAD_INVALID_JSON'
  | 'CAD_REVIEW_THREAD_UNSUPPORTED_VERSION'
  | 'CAD_REVIEW_THREAD_INVALID_FIELD'
  | 'CAD_REVIEW_THREAD_INVALID_REFERENCE'
  | 'CAD_REVIEW_THREAD_CLOSE_RECEIPT_MISSING'

/** 线程字段或状态约束非法。 */
export class CadReviewThreadError extends HarnessError {
  declare readonly code: CadReviewThreadErrorCode

  /**
   * @param code - 稳定分类。
   * @param message - 具体原因。
   */
  constructor(code: CadReviewThreadErrorCode, message: string) {
    super(message, code)
    this.name = 'CadReviewThreadError'
  }
}

const SHA256 = /^[0-9a-f]{64}$/u
const CONTROL = /[\u0000-\u001f\u007f]/u
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,128}$/u
const TOPOLOGY_ID = /^Face\d+$/u
const STATUSES: readonly CadReviewThreadStatus[] = ['open', 'addressed', 'closed', 'invalidated']
const ROLES: readonly CadReviewMessageRole[] = ['agent', 'reviewer']

function fail(code: CadReviewThreadErrorCode, message: string): never {
  throw new CadReviewThreadError(code, message)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail('CAD_REVIEW_THREAD_INVALID_FIELD', `${path} 必须是对象`)
  return value
}

function requireKeys(value: Record<string, unknown>, path: string, required: readonly string[], optional: readonly string[] = []): void {
  const missing = required.find(key => !Object.hasOwn(value, key))
  if (missing !== undefined) fail('CAD_REVIEW_THREAD_INVALID_FIELD', `${path}.${missing} 缺失`)
  const extra = Object.keys(value).find(key => !required.includes(key) && !optional.includes(key))
  if (extra !== undefined) fail('CAD_REVIEW_THREAD_INVALID_FIELD', `${path}.${extra} 不是已支持字段`)
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '' || CONTROL.test(value)) {
    fail('CAD_REVIEW_THREAD_INVALID_FIELD', `${path} 必须是非空安全字符串`)
  }
  return value
}

function safeId(value: unknown, path: string): string {
  const result = text(value, path)
  if (!SAFE_ID.test(result) || TOPOLOGY_ID.test(result) || result.startsWith('anchor:')) {
    fail('CAD_REVIEW_THREAD_INVALID_FIELD', `${path} 必须是稳定对象或规则标识，不能使用 Face13 或 AnchorId`)
  }
  return result
}

function finite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('CAD_REVIEW_THREAD_INVALID_FIELD', `${path} 必须是有限数`)
  }
  return value
}

function assertScope(value: unknown): asserts value is CadSourceScope {
  const scope = record(value, 'thread.scope')
  if (scope['scopeType'] === 'case') {
    requireKeys(scope, 'thread.scope', ['scopeType', 'caseId'])
    text(scope['caseId'], 'thread.scope.caseId')
    return
  }
  if (scope['scopeType'] === 'project') {
    requireKeys(scope, 'thread.scope', ['scopeType', 'matterId', 'projectId'])
    text(scope['matterId'], 'thread.scope.matterId')
    text(scope['projectId'], 'thread.scope.projectId')
    return
  }
  fail('CAD_REVIEW_THREAD_INVALID_FIELD', 'thread.scope.scopeType 必须是 case 或 project')
}

function assertRef(value: unknown, path: string, prefix?: string): asserts value is SourceContentRef {
  const ref = record(value, path)
  requireKeys(ref, path, ['ref', 'sha256', 'mediaType'])
  const reference = text(ref['ref'], `${path}.ref`)
  const sha256 = text(ref['sha256'], `${path}.sha256`)
  const mediaType = ref['mediaType']
  if (!SHA256.test(sha256)
    || typeof mediaType !== 'string'
    || !(SOURCE_MEDIA_TYPES as readonly string[]).includes(mediaType)) {
    fail('CAD_REVIEW_THREAD_INVALID_REFERENCE', `${path} 的 sha256 或 mediaType 不合法`)
  }
  if (prefix !== undefined && (reference !== `${prefix}@${sha256}` || mediaType !== 'application/json')) {
    fail('CAD_REVIEW_THREAD_INVALID_REFERENCE', `${path} 必须是绑定相同摘要的 ${prefix} 与 application/json`)
  }
  if (prefix === undefined
    && (reference.startsWith('/') || reference.startsWith('\\') || reference.split(/[\\/]/u).includes('..'))) {
    fail('CAD_REVIEW_THREAD_INVALID_REFERENCE', `${path}.ref 必须是受限相对引用`)
  }
}

function assertMessages(value: unknown): void {
  if (!Array.isArray(value) || value.length === 0) {
    fail('CAD_REVIEW_THREAD_INVALID_FIELD', 'thread.messages 必须是非空数组')
  }
  for (const [index, raw] of value.entries()) {
    const path = `thread.messages[${String(index)}]`
    const message = record(raw, path)
    requireKeys(message, path, ['authorRole', 'authorLabel', 'text', 'at'])
    if (typeof message['authorRole'] !== 'string'
      || !ROLES.includes(message['authorRole'] as CadReviewMessageRole)) {
      fail('CAD_REVIEW_THREAD_INVALID_FIELD', `${path}.authorRole 必须是 agent 或 reviewer`)
    }
    text(message['authorLabel'], `${path}.authorLabel`)
    text(message['text'], `${path}.text`)
    const at = text(message['at'], `${path}.at`)
    if (!Number.isFinite(Date.parse(at))) fail('CAD_REVIEW_THREAD_INVALID_FIELD', `${path}.at 必须是 ISO 8601 时间`)
  }
}

function assertLocationHint(value: unknown): void {
  const hint = record(value, 'thread.locationHint')
  requireKeys(hint, 'thread.locationHint', [], ['point3d', 'view', 'pointMm'])
  if (hint['point3d'] !== undefined) {
    if (!Array.isArray(hint['point3d']) || hint['point3d'].length !== 3) {
      fail('CAD_REVIEW_THREAD_INVALID_FIELD', 'thread.locationHint.point3d 必须是三个有限数')
    }
    hint['point3d'].forEach((entry, index) => { finite(entry, `thread.locationHint.point3d[${String(index)}]`) })
  }
  if (hint['view'] !== undefined) text(hint['view'], 'thread.locationHint.view')
  if (hint['pointMm'] !== undefined) {
    if (!Array.isArray(hint['pointMm']) || hint['pointMm'].length !== 2) {
      fail('CAD_REVIEW_THREAD_INVALID_FIELD', 'thread.locationHint.pointMm 必须是两个有限数')
    }
    hint['pointMm'].forEach((entry, index) => { finite(entry, `thread.locationHint.pointMm[${String(index)}]`) })
  }
}

/**
 * 校验一个不可变复核线程版本。
 * @param value - 待校验值。
 * @returns 校验通过时不返回值。
 */
export function assertCadReviewThread(value: unknown): asserts value is CadReviewThread {
  const thread = record(value, 'thread')
  if (!Object.hasOwn(thread, 'schemaVersion')) fail('CAD_REVIEW_THREAD_UNSUPPORTED_VERSION', 'thread.schemaVersion 缺失')
  if (thread['schemaVersion'] !== 1) {
    fail('CAD_REVIEW_THREAD_UNSUPPORTED_VERSION', `thread.schemaVersion 只支持 1，收到 ${String(thread['schemaVersion'])}`)
  }
  requireKeys(thread, 'thread', [
    'schemaVersion', 'threadId', 'scope', 'componentId', 'ruleId', 'sourceBundleRef',
    'status', 'messages', 'attachments',
  ], ['mappingRef', 'stateRef', 'locationHint', 'resolutionReceiptRef', 'parentRevisionSha256'])
  text(thread['threadId'], 'thread.threadId')
  assertScope(thread['scope'])
  safeId(thread['componentId'], 'thread.componentId')
  safeId(thread['ruleId'], 'thread.ruleId')
  assertRef(thread['sourceBundleRef'], 'thread.sourceBundleRef', 'cad_source_bundle')
  if (thread['mappingRef'] !== undefined) assertRef(thread['mappingRef'], 'thread.mappingRef', 'cad_mapping_resolution')
  if (thread['stateRef'] !== undefined) assertRef(thread['stateRef'], 'thread.stateRef', 'cad_state_manifest')
  if (typeof thread['status'] !== 'string'
    || !STATUSES.includes(thread['status'] as CadReviewThreadStatus)) {
    fail('CAD_REVIEW_THREAD_INVALID_FIELD', `thread.status 必须是 ${STATUSES.join('、')}`)
  }
  assertMessages(thread['messages'])
  if (!Array.isArray(thread['attachments'])) fail('CAD_REVIEW_THREAD_INVALID_FIELD', 'thread.attachments 必须是数组')
  thread['attachments'].forEach((attachment, index) => { assertRef(attachment, `thread.attachments[${String(index)}]`) })
  if (thread['locationHint'] !== undefined) assertLocationHint(thread['locationHint'])
  if (thread['resolutionReceiptRef'] !== undefined) {
    const receipt = text(thread['resolutionReceiptRef'], 'thread.resolutionReceiptRef')
    if (!/^figure_review@[0-9a-f]{64}$/u.test(receipt)) {
      fail('CAD_REVIEW_THREAD_INVALID_REFERENCE', 'thread.resolutionReceiptRef 必须是 figure_review@<64 位摘要>')
    }
  }
  if (thread['status'] === 'closed' && thread['resolutionReceiptRef'] === undefined) {
    fail('CAD_REVIEW_THREAD_CLOSE_RECEIPT_MISSING', 'closed 复核线程必须携带 resolutionReceiptRef')
  }
  if (thread['parentRevisionSha256'] !== undefined) {
    const parent = text(thread['parentRevisionSha256'], 'thread.parentRevisionSha256')
    if (!SHA256.test(parent)) fail('CAD_REVIEW_THREAD_INVALID_FIELD', 'thread.parentRevisionSha256 必须是完整 64 位摘要')
  }
}

/**
 * 解析复核线程 JSON。
 * @param source - JSON 正文。
 * @returns 已校验线程。
 */
export function parseCadReviewThreadJson(source: string): CadReviewThread {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    fail('CAD_REVIEW_THREAD_INVALID_JSON', 'CAD 复核线程不是合法 JSON')
  }
  assertCadReviewThread(parsed)
  return parsed
}

/**
 * 以 canonical JSON 序列化线程。
 * @param thread - 已校验线程。
 * @returns 稳定 UTF-8 文本。
 */
export function serializeCadReviewThread(thread: CadReviewThread): string {
  assertCadReviewThread(thread)
  return canonicalJson(thread)
}

/**
 * 计算线程版本摘要。
 * @param thread - 已校验线程。
 * @returns canonical JSON 的 64 位 SHA-256。
 */
export function cadReviewThreadDigest(thread: CadReviewThread): string {
  return sha256Hex(serializeCadReviewThread(thread))
}
