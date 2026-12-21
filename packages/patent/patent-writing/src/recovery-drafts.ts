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

function parseDraft(text: string, label: string): WritingRecoveryDraft {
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
): Promise<ProjectId> {
  const snapshot = await ManagedWritingSnapshot.load(options.patentCase, options.workspaceRoot, matterId)
  return snapshot.resolveDocumentById(scope.resourceId, scope.baseRevisionId).projectId
}

async function readStoredDraft(path: string): Promise<WritingRecoveryDraft | undefined> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isENOENT(error)) return undefined
    throw writingError('writing/document-unreadable', '无法读取本机恢复稿', { cause: error })
  }
  return parseDraft(text, path)
}

/**
 * Write one local recovery draft when its edit sequence is newer than the stored draft.
 * @param options - Case service, workspace, principal, byte limit, and clock dependencies.
 * @param matterId - Managed case identity.
 * @param request - Draft scope, edit sequence, and current editor text.
 * @returns Whether the draft was applied and the retained draft.
 */
export async function writeRecoveryDraft(
  options: RecoveryDraftStoreOptions,
  matterId: MatterId,
  request: WriteRecoveryDraftRequest,
): Promise<WriteRecoveryDraftResult> {
  if (!matterIdSchema.safeParse(matterId).success) {
    throw writingError('writing/invalid-input', `matterId 无效：${matterId}`)
  }
  const parsed = writeSchema.safeParse(request)
  if (!parsed.success) {
    throw writingError('writing/invalid-input', `恢复稿参数无效：${parsed.error.issues.map(issue => issue.message).join('；')}`)
  }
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
  const projectId = await resolveDocumentProject(options, matterId, scope)
  const path = draftPath(options, matterId, projectId, scope)
  const existing = await readStoredDraft(path)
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
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`
  await writeFile(temporary, JSON.stringify({ version: 1, ...draft }), 'utf8')
  await rename(temporary, path)
  return { status: 'applied', draft }
}

/**
 * Read one local recovery draft for an exact scope.
 * @param options - Case service, workspace, principal, byte limit, and clock dependencies.
 * @param matterId - Managed case identity.
 * @param scope - Resource, base revision, editor instance, and optional profile.
 * @returns Stored draft, or `null` when none exists.
 */
export async function readRecoveryDraft(
  options: RecoveryDraftStoreOptions,
  matterId: MatterId,
  scope: RecoveryDraftScope,
): Promise<WritingRecoveryDraft | null> {
  if (!matterIdSchema.safeParse(matterId).success) {
    throw writingError('writing/invalid-input', `matterId 无效：${matterId}`)
  }
  const parsed = parseScope(scope)
  const projectId = await resolveDocumentProject(options, matterId, parsed)
  const path = draftPath(options, matterId, projectId, parsed)
  const draft = await readStoredDraft(path)
  return draft === undefined ? null : draft
}

/**
 * Remove one local recovery draft for an exact scope.
 * @param options - Case service, workspace, principal, byte limit, and clock dependencies.
 * @param matterId - Managed case identity.
 * @param scope - Resource, base revision, editor instance, and optional profile.
 * @returns Whether a stored draft was removed.
 */
export async function clearRecoveryDraft(
  options: RecoveryDraftStoreOptions,
  matterId: MatterId,
  scope: RecoveryDraftScope,
): Promise<ClearRecoveryDraftResult> {
  if (!matterIdSchema.safeParse(matterId).success) {
    throw writingError('writing/invalid-input', `matterId 无效：${matterId}`)
  }
  const parsed = parseScope(scope)
  const projectId = await resolveDocumentProject(options, matterId, parsed)
  const path = draftPath(options, matterId, projectId, parsed)
  try {
    await rm(path)
    return { cleared: true }
  } catch (error) {
    if (isENOENT(error)) return { cleared: false }
    throw writingError('writing/document-unreadable', '无法清除本机恢复稿', { cause: error })
  }
}
