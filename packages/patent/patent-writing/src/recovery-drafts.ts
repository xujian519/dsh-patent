/**
 * Device-local editing recovery drafts isolated by principal, profile, matter, project,
 * document, editor instance, and base revision.
 * @module @deepseek-ai/dsh-patent-writing/recovery-drafts
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { isENOENT } from '@deepseek-ai/dsh-value'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type { Digest, MatterId, ProjectId, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import {
  ManagedWritingSnapshot,
  matterIdSchema,
  resourceIdSchema,
  revisionIdSchema,
} from './case-model.ts'
import { writingError } from './errors.ts'
import type {
  ClearRecoveryDraftResult,
  RecoveryDraftScope,
  WriteRecoveryDraftRequest,
  WriteRecoveryDraftResult,
  WritingRecoveryDraft,
} from './types.ts'

const encoder = new TextEncoder()

const scopeSchema = z.object({
  resourceId: resourceIdSchema,
  baseRevisionId: revisionIdSchema,
  editorInstanceId: z.string().min(1).max(200).refine(value => value.trim() === value, 'editorInstanceId 不能为空白'),
  profileId: z.string().min(1).max(100).refine(value => value.trim() === value, 'profileId 不能为空白').optional(),
}).strict()

const writeSchema = scopeSchema.extend({
  editSequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  content: z.string(),
})

const storedDraftSchema = z.object({
  version: z.literal(1),
  matterId: matterIdSchema,
  projectId: z.string().regex(/^project_[0-9a-f]{32}$/u, 'projectId 无效'),
  resourceId: resourceIdSchema,
  baseRevisionId: revisionIdSchema,
  profileId: z.string(),
  editorInstanceId: z.string(),
  editSequence: z.number().int().min(1),
  content: z.string(),
  contentDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/u, 'contentDigest 无效'),
  updatedAt: z.string(),
}).strict()

/** Dependencies for one recovery draft operation. */
export interface RecoveryDraftStoreOptions {
  /** Public case service carrying the current host invocation. */
  readonly patentCase: PatentCase
  /** Authorized workspace root used to resolve documents through case state. */
  readonly workspaceRoot: string
  /** Trusted principal identity string used for local isolation. */
  readonly principalIdentity: string
  /** Maximum draft UTF-8 byte length; defaults to the service document read limit. */
  readonly maxBytes: number
  /** Clock used for new draft timestamps; defaults to the system clock. */
  readonly now?: () => Date
}

function parseScope(scope: RecoveryDraftScope): {
  resourceId: ResourceId
  baseRevisionId: RevisionId
  editorInstanceId: string
  profileId: string
} {
  const parsed = scopeSchema.safeParse(scope)
  if (!parsed.success) {
    throw writingError('writing/invalid-input', `恢复稿范围无效：${parsed.error.issues.map(issue => issue.message).join('；')}`)
  }
  return {
    resourceId: parsed.data.resourceId,
    baseRevisionId: parsed.data.baseRevisionId,
    editorInstanceId: parsed.data.editorInstanceId,
    profileId: parsed.data.profileId ?? 'default',
  }
}

function digestOf(options: RecoveryDraftStoreOptions, value: unknown): string {
  return options.patentCase.digestContent(encoder.encode(options.patentCase.canonicalize(value)))
    .slice('sha256:'.length)
}

function draftPath(
  options: RecoveryDraftStoreOptions,
  matterId: MatterId,
  projectId: ProjectId,
  scope: { resourceId: ResourceId; baseRevisionId: RevisionId; editorInstanceId: string; profileId: string },
): string {
  const root = join(options.patentCase.config.deviceRoot, 'writing-recovery')
  const principal = digestOf(options, { kind: 'writing.recovery.principal', value: options.principalIdentity })
  const profile = digestOf(options, { kind: 'writing.recovery.profile', value: scope.profileId })
  const editor = digestOf(options, { kind: 'writing.recovery.editor', value: scope.editorInstanceId })
  return join(root, principal, profile, matterId, projectId, scope.resourceId, scope.baseRevisionId, `${editor}.json`)
}

interface ExpectedDraftScope {
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly resourceId: ResourceId
  readonly baseRevisionId: RevisionId
  readonly profileId: string
  readonly editorInstanceId: string
}

function parseDraft(
  options: RecoveryDraftStoreOptions,
  text: string,
  label: string,
  expected: ExpectedDraftScope,
): WritingRecoveryDraft {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw writingError('writing/document-unreadable', `恢复稿 ${label} 不是有效 JSON`, { cause: error })
  }
  const parsed = storedDraftSchema.safeParse(raw)
  if (!parsed.success) {
    throw writingError('writing/document-unreadable', `恢复稿 ${label} 字段无效`, { cause: parsed.error })
  }
  const storedScope = JSON.stringify([
    parsed.data.matterId,
    parsed.data.projectId,
    parsed.data.resourceId,
    parsed.data.baseRevisionId,
    parsed.data.profileId,
    parsed.data.editorInstanceId,
  ])
  const expectedScope = JSON.stringify([
    expected.matterId,
    expected.projectId,
    expected.resourceId,
    expected.baseRevisionId,
    expected.profileId,
    expected.editorInstanceId,
  ])
  if (storedScope !== expectedScope) {
    throw writingError('writing/document-unreadable', `恢复稿 ${label} 范围与请求不一致`)
  }
  if (parsed.data.contentDigest !== options.patentCase.digestContent(encoder.encode(parsed.data.content))) {
    throw writingError('writing/document-unreadable', `恢复稿 ${label} 内容摘要与正文不一致`)
  }
  return {
    matterId: parsed.data.matterId,
    projectId: parsed.data.projectId as ProjectId,
    resourceId: parsed.data.resourceId,
    baseRevisionId: parsed.data.baseRevisionId,
    profileId: parsed.data.profileId,
    editorInstanceId: parsed.data.editorInstanceId,
    editSequence: parsed.data.editSequence,
    content: parsed.data.content,
    contentDigest: parsed.data.contentDigest as Digest,
    updatedAt: parsed.data.updatedAt,
  }
}

async function resolveDocumentProject(
  options: RecoveryDraftStoreOptions,
  matterId: MatterId,
  scope: { resourceId: ResourceId; baseRevisionId: RevisionId },
  action: string,
): Promise<ProjectId> {
  const snapshot = await ManagedWritingSnapshot.load(options.patentCase, options.workspaceRoot, matterId)
  snapshot.assertRestrictionAllowed(options.patentCase, { action, resourceIds: [scope.resourceId] })
  return snapshot.resolveDocumentById(scope.resourceId, scope.baseRevisionId).projectId
}

async function readStoredDraft(
  options: RecoveryDraftStoreOptions,
  path: string,
  expected: ExpectedDraftScope,
): Promise<WritingRecoveryDraft | undefined> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isENOENT(error)) return undefined
    throw writingError('writing/document-unreadable', '无法读取本机恢复稿', { cause: error })
  }
  return parseDraft(options, text, path, expected)
}

async function discardTemporaryFile(path: string): Promise<void> {
  try {
    await rm(path, { force: true })
  } catch (_cleanupFailed) {
    // A leftover temporary recovery file is not referenced by the committed draft path.
  }
}

/**
 * Write one local recovery draft when its edit sequence is newer than the stored draft.
 * @param options - Case service, workspace, principal, byte limit, and clock dependencies.
 * @param matterId - Managed case identity.
 * @param request - Draft scope, edit sequence, and current editor text.
 * @param signal - Optional cancellation signal checked before every durable write.
 * @param guard - Optional authorization and restriction guard rechecked immediately before the local file side effect.
 * @returns Whether the draft was applied and the retained draft.
 */
export async function writeRecoveryDraft(
  options: RecoveryDraftStoreOptions,
  matterId: MatterId,
  request: WriteRecoveryDraftRequest,
  signal?: AbortSignal,
  guard?: () => Promise<void>,
): Promise<WriteRecoveryDraftResult> {
  if (!matterIdSchema.safeParse(matterId).success) {
    throw writingError('writing/invalid-input', `matterId 无效：${matterId}`)
  }
  const parsed = writeSchema.safeParse(request)
  if (!parsed.success) {
    throw writingError('writing/invalid-input', `恢复稿参数无效：${parsed.error.issues.map(issue => issue.message).join('；')}`)
  }
  signal?.throwIfAborted()
  const scope = {
    resourceId: parsed.data.resourceId,
    baseRevisionId: parsed.data.baseRevisionId,
    editorInstanceId: parsed.data.editorInstanceId,
    profileId: parsed.data.profileId ?? 'default',
  }
  const bytes = encoder.encode(parsed.data.content)
  if (bytes.byteLength > options.maxBytes) {
    throw writingError('writing/document-too-large', `恢复稿大小 ${bytes.byteLength} 字节超过上限 ${options.maxBytes}`)
  }
  const projectId = await resolveDocumentProject(options, matterId, scope, 'writing.recovery.write')
  const path = draftPath(options, matterId, projectId, scope)
  const expected: ExpectedDraftScope = { matterId, projectId, ...scope }
  const existing = await readStoredDraft(options, path, expected)
  if (existing !== undefined && existing.editSequence >= parsed.data.editSequence) {
    return { status: 'ignored', draft: existing }
  }
  const draft: WritingRecoveryDraft = {
    matterId,
    projectId,
    resourceId: scope.resourceId,
    baseRevisionId: scope.baseRevisionId,
    profileId: scope.profileId,
    editorInstanceId: scope.editorInstanceId,
    editSequence: parsed.data.editSequence,
    content: parsed.data.content,
    contentDigest: options.patentCase.digestContent(bytes),
    updatedAt: (options.now?.() ?? new Date()).toISOString(),
  }
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`
  signal?.throwIfAborted()
  await guard?.()
  signal?.throwIfAborted()
  try {
    await mkdir(dirname(path), { recursive: true })
    signal?.throwIfAborted()
    await writeFile(temporary, JSON.stringify({ version: 1, ...draft }), 'utf8')
    signal?.throwIfAborted()
    await rename(temporary, path)
  } catch (error) {
    await discardTemporaryFile(temporary)
    if (signal?.aborted === true) signal.throwIfAborted()
    throw writingError('writing/document-unreadable', '无法写入本机恢复稿', { cause: error })
  }
  return { status: 'applied', draft }
}

/**
 * Read one local recovery draft for an exact scope.
 * @param options - Case service, workspace, principal, byte limit, and clock dependencies.
 * @param matterId - Managed case identity.
 * @param scope - Resource, base revision, editor instance, and optional profile.
 * @param signal - Optional cancellation signal checked before reading the draft.
 * @returns Stored draft, or `null` when none exists.
 */
export async function readRecoveryDraft(
  options: RecoveryDraftStoreOptions,
  matterId: MatterId,
  scope: RecoveryDraftScope,
  signal?: AbortSignal,
): Promise<WritingRecoveryDraft | null> {
  if (!matterIdSchema.safeParse(matterId).success) {
    throw writingError('writing/invalid-input', `matterId 无效：${matterId}`)
  }
  signal?.throwIfAborted()
  const parsed = parseScope(scope)
  const projectId = await resolveDocumentProject(options, matterId, parsed, 'writing.recovery.read')
  const path = draftPath(options, matterId, projectId, parsed)
  signal?.throwIfAborted()
  const draft = await readStoredDraft(options, path, { matterId, projectId, ...parsed })
  return draft === undefined ? null : draft
}

/**
 * Remove one local recovery draft for an exact scope.
 * @param options - Case service, workspace, principal, byte limit, and clock dependencies.
 * @param matterId - Managed case identity.
 * @param scope - Resource, base revision, editor instance, and optional profile.
 * @param signal - Optional cancellation signal checked before deleting the draft.
 * @param guard - Optional authorization and restriction guard rechecked immediately before removing the local file.
 * @returns Whether a stored draft was removed.
 */
export async function clearRecoveryDraft(
  options: RecoveryDraftStoreOptions,
  matterId: MatterId,
  scope: RecoveryDraftScope,
  signal?: AbortSignal,
  guard?: () => Promise<void>,
): Promise<ClearRecoveryDraftResult> {
  if (!matterIdSchema.safeParse(matterId).success) {
    throw writingError('writing/invalid-input', `matterId 无效：${matterId}`)
  }
  signal?.throwIfAborted()
  const parsed = parseScope(scope)
  const projectId = await resolveDocumentProject(options, matterId, parsed, 'writing.recovery.clear')
  const path = draftPath(options, matterId, projectId, parsed)
  signal?.throwIfAborted()
  await guard?.()
  signal?.throwIfAborted()
  try {
    await rm(path)
    return { cleared: true }
  } catch (error) {
    if (isENOENT(error)) return { cleared: false }
    throw writingError('writing/document-unreadable', '无法清除本机恢复稿', { cause: error })
  }
}
