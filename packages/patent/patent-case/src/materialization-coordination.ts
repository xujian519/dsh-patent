import type { BigIntStats } from 'node:fs'
import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { canonicalDigest, contentDigest } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import type {
  MaterializationBinding,
  MaterializationBindingView,
  MaterializationChangeObservation,
  MaterializationContinuation,
  MaterializationFileIdentity,
  MaterializationPendingConfirmation,
} from './materialization.ts'
import type { Digest } from './types.ts'

/** Local binding mutations produced by one workspace reconciliation. */
export interface MaterializationCoordinationChanges {
  readonly continued: readonly MaterializationContinuation[]
  readonly deleted: readonly MaterializationBinding[]
  readonly pending: readonly MaterializationPendingConfirmation[]
}

/** Dependencies supplied by the materialization store to one reconciliation. */
export interface MaterializationReconciliationInput {
  readonly workspaceRoot: string
  readonly bindings: readonly MaterializationBinding[]
  readonly states: readonly MaterializationBindingView[]
  readonly readChange: (binding: MaterializationBinding) => Promise<MaterializationChangeObservation>
  readonly publishBinding: (binding: MaterializationBinding) => Promise<boolean>
}

interface WorkspaceFileObservation {
  readonly relativePath: string
  readonly absolutePath: string
  readonly byteLength: number
  readonly fileIdentity: MaterializationFileIdentity
}

function unavailable(message: string, cause: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('SERVICE_UNAVAILABLE', message, { cause })
}

function fileIdentityFromStats(stats: BigIntStats): MaterializationFileIdentity {
  return {
    device: stats.dev.toString(),
    inode: stats.ino.toString(),
    birthtimeNs: stats.birthtimeNs.toString(),
  }
}

/**
 * Read the OS-local identity of one readable file.
 * @param path - Absolute path of the readable file.
 * @returns Device, inode, and birth time used only for local correlation.
 */
export async function observeFileIdentity(path: string): Promise<MaterializationFileIdentity> {
  try {
    return fileIdentityFromStats(await lstat(path, { bigint: true }))
  } catch (error) {
    /* v8 ignore next -- Only external replacement between publication and lstat reaches this OS failure. */
    throw unavailable('无法读取可读文件身份', error)
  }
}

/**
 * Reopen one file and read its full contents from the same descriptor used to
 * inspect identity, bypassing candidate-scan caches for pre-publication proof.
 * @param path - Absolute path of the continuation target.
 * @returns Fresh identity and content digest verified from one descriptor.
 */
async function freshFileDigest(path: string): Promise<{ readonly fileIdentity: MaterializationFileIdentity; readonly digest: Digest }> {
  try {
    const handle = await open(path, 'r')
    try {
      const before = await handle.stat({ bigint: true })
      if (!before.isFile()) throw /* plain-error: 非普通文件由外层 catch 统一转换为 PatentCaseProtocolError。 */ new Error('目标不是普通文件')
      const bytes = await handle.readFile()
      const after = await handle.stat({ bigint: true })
      if (before.dev !== after.dev || before.ino !== after.ino || before.birthtimeNs !== after.birthtimeNs
        || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
        throw /* plain-error: 读取期间文件变化由外层 catch 统一转换为 PatentCaseProtocolError。 */ new Error('读取期间文件发生变化')
      }
      return { fileIdentity: fileIdentityFromStats(after), digest: contentDigest(bytes) }
    } finally {
      await handle.close()
    }
  } catch (error) {
    throw unavailable('无法重新读取生效候选文件', error)
  }
}

function sameFileIdentity(
  left: MaterializationFileIdentity,
  right: MaterializationFileIdentity,
): boolean {
  return left.device === right.device
    && left.inode === right.inode
    && left.birthtimeNs === right.birthtimeNs
}

function isMaterializationCandidatePath(relativePath: string): boolean {
  return !relativePath.includes('\\') && !relativePath.includes(':')
}

async function listWorkspaceFiles(workspaceRoot: string): Promise<WorkspaceFileObservation[]> {
  const root = resolve(workspaceRoot)
  const files: WorkspaceFileObservation[] = []
  const walk = async (directory: string, prefix: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      throw unavailable('无法扫描可读文件工作目录', error)
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.isSymbolicLink()) continue
      const relativePath = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name.toLowerCase() === '_patent-case') continue
        await walk(join(directory, entry.name), relativePath)
        continue
      }
      /* v8 ignore next -- Symlinks and directories are handled above; other special files are not materialization targets. */
      if (!entry.isFile()) continue
      if (!isMaterializationCandidatePath(relativePath)) continue
      const absolutePath = join(directory, entry.name)
      let stats: BigIntStats
      try {
        stats = await lstat(absolutePath, { bigint: true })
      } catch (error) {
        /* v8 ignore next -- Only external deletion between readdir and lstat reaches this failure. */
        throw unavailable('无法检查工作目录中的可读文件', error)
      }
      files.push({ relativePath, absolutePath, byteLength: Number(stats.size), fileIdentity: fileIdentityFromStats(stats) })
    }
  }
  await walk(root, '')
  return files
}

/**
 * Derive the stable local binding filename key.
 * @param binding - Workspace, resource, revision, and relative path identifying one binding.
 * @returns SHA-256 hex key without the `sha256:` prefix.
 */
export function materializationBindingKey(binding: Pick<MaterializationBinding,
  'workspaceRoot' | 'resourceId' | 'revisionId' | 'relativePath'>): string {
  return canonicalDigest({
    workspaceRoot: binding.workspaceRoot,
    resourceId: binding.resourceId,
    revisionId: binding.revisionId,
    relativePath: binding.relativePath,
  }).slice('sha256:'.length)
}

/**
 * Append uniquely evidenced binding continuations and report every other external observation.
 * Readable files and portable package records are never modified.
 * @param input - Authorized bindings, their current states, and store callbacks.
 * @returns Established continuations, observed deletions, and pending decisions.
 */
export async function reconcileMaterializationBindings(
  input: MaterializationReconciliationInput,
): Promise<MaterializationCoordinationChanges> {
  const root = resolve(input.workspaceRoot)
  const boundPaths = new Map(input.bindings.map(binding => [binding.relativePath, binding]))
  const files = await listWorkspaceFiles(root)
  const digestCache = new Map<string, Digest>()
  const digestOf = async (file: WorkspaceFileObservation): Promise<Digest> => {
    const cached = digestCache.get(file.absolutePath)
    if (cached !== undefined) return cached
    try {
      const digest = contentDigest(await readFile(file.absolutePath))
      digestCache.set(file.absolutePath, digest)
      return digest
    } catch (error) {
      throw unavailable('无法读取候选可读文件内容', error)
    }
  }
  const findCopies = async (binding: MaterializationBinding): Promise<string[]> => {
    const copies: string[] = []
    for (const file of files) {
      if (boundPaths.has(file.relativePath) || file.byteLength !== binding.byteLength) continue
      if (await digestOf(file) === binding.snapshotDigest) copies.push(file.relativePath)
    }
    return copies
  }
  const isContinued = (view: MaterializationBindingView): boolean => input.states.some(other =>
    other.binding.continuedFrom?.bindingKey === materializationBindingKey(view.binding))
  const pending: MaterializationPendingConfirmation[] = []
  const deleted: MaterializationBinding[] = []
  const candidatesByTarget = new Map<string, Array<{
    readonly source: MaterializationBinding
    readonly target: WorkspaceFileObservation
  }>>()

  for (const current of input.states) {
    if (current.state !== 'missing' || isContinued(current)) continue
    const binding = current.binding
    if (binding.fileIdentity === undefined || binding.fileIdentity.inode === '0') {
      pending.push({ binding, reason: 'identity-unavailable', candidateRelativePaths: [] })
      continue
    }
    const identity = binding.fileIdentity
    const identityMatches = files.filter(file => sameFileIdentity(file.fileIdentity, identity))
    if (identityMatches.length === 0) {
      const copies = await findCopies(binding)
      if (copies.length === 0) deleted.push(binding)
      else pending.push({ binding, reason: 'possible-copy', candidateRelativePaths: copies })
      continue
    }
    if (identityMatches.length > 1) {
      pending.push({
        binding,
        reason: 'ambiguous-identity',
        candidateRelativePaths: identityMatches.map(file => file.relativePath),
      })
      continue
    }
    const target = identityMatches[0] as WorkspaceFileObservation
    const existingBinding = boundPaths.get(target.relativePath)
    if (existingBinding !== undefined) {
      if (existingBinding.resourceId !== binding.resourceId
        || existingBinding.revisionId !== binding.revisionId
        || existingBinding.snapshotDigest !== binding.snapshotDigest) {
        pending.push({
          binding,
          reason: 'path-conflict',
          candidateRelativePaths: [target.relativePath],
        })
      }
      continue
    }
    const observed = await input.readChange({ ...binding, relativePath: target.relativePath })
    if (observed.state === 'unchanged') {
      const candidates = candidatesByTarget.get(target.relativePath)
      const candidate = { source: binding, target }
      if (candidates === undefined) candidatesByTarget.set(target.relativePath, [candidate])
      else candidates.push(candidate)
    } else {
      pending.push({
        binding,
        reason: 'content-mismatch',
        candidateRelativePaths: [target.relativePath],
      })
    }
  }

  const continued: MaterializationContinuation[] = []
  for (const [targetPath, candidates] of candidatesByTarget) {
    const distinct = new Map<string, (typeof candidates)[number]>()
    for (const candidate of candidates) distinct.set(materializationBindingKey(candidate.source), candidate)
    if (distinct.size > 1) {
      for (const candidate of distinct.values()) {
        pending.push({
          binding: candidate.source,
          reason: 'ambiguous-identity',
          candidateRelativePaths: [targetPath],
        })
      }
      continue
    }
    const candidate = [...distinct.values()][0] as (typeof candidates)[number]
    const fresh = await freshFileDigest(candidate.target.absolutePath)
    const freshIdentity = fresh.fileIdentity
    const freshDigest = fresh.digest
    /* v8 ignore next 7 -- The target was verified above; only external replacement before publication reaches this conflict. */
    if (!sameFileIdentity(candidate.source.fileIdentity as MaterializationFileIdentity, freshIdentity)
      || freshDigest !== candidate.source.snapshotDigest) {
      pending.push({
        binding: candidate.source,
        reason: 'content-mismatch',
        candidateRelativePaths: [targetPath],
      })
      continue
    }
    const continuation: MaterializationBinding = {
      ...candidate.source,
      relativePath: targetPath,
      fileIdentity: freshIdentity,
      continuedFrom: {
        bindingKey: materializationBindingKey(candidate.source),
        relativePath: candidate.source.relativePath,
      },
    }
    /* v8 ignore next 2 -- The per-matter lock filters existing target bindings; only a non-locking writer can make this link lose. */
    if (!await input.publishBinding(continuation)) continue
    continued.push({ from: candidate.source, to: continuation })
  }

  return { continued, deleted, pending }
}
