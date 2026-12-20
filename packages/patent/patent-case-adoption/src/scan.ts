import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import type { Dirent, Stats } from 'node:fs'
import { lstat, open, readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Digest } from '@deepseek-ai/dsh-patent-case'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { parseLegacyArtifactIndex } from './artifact-index.ts'
import {
  CANDIDATE_LAYOUT_DIRECTORY_NAMES,
  classifyAdoptionContentRole,
  classifyCandidateAreaKind,
  exclusionReasonForDirectory,
} from './classification.ts'
import {
  ADOPTION_EXCLUSION_REASONS,
  ADOPTION_SCANNER_VERSION,
  DEFAULT_EXCLUDED_FILE_NAMES,
} from './constants.ts'
import { AdoptionScanError } from './errors.ts'
import { parseMatterLog } from './log.ts'
import { projectGroupsOf, type AdoptionProjectGroup } from './project-groups.ts'
import { compareText, dedupStats, roleCountsOf, sumBytes } from './stats.ts'
import type {
  AdoptionCandidatePreview,
  AdoptionContentRole,
  AdoptionExclusionCounts,
  AdoptionExclusionReason,
  AdoptionExclusionSummary,
  AdoptionMatterLogSummary,
  AdoptionPreviewId,
  AdoptionProjectHint,
  AdoptionScanOptions,
  AdoptionScanResult,
  AdoptionSpaceSummary,
  AdoptionUnassignedPreview,
} from './types.ts'
import { validateAdoptionScanResult } from './validation.ts'

const SCAN_CHUNK_BYTES = 1024 * 1024
// Bitwise OR treats an absent Windows O_NOFOLLOW as zero; dirent checks still skip symlinks.
const OPEN_READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW
const SYSTEM_FILE_NAMES: ReadonlySet<string> = new Set(DEFAULT_EXCLUDED_FILE_NAMES.map(name => name.toLowerCase()))
const TEMPORARY_FILE_RE = /^(?:~\$.*|.*~)$|\.(?:tmp|temp|part|swp|swo|crdownload)$/iu

interface MutableExclusionCounts {
  directories: number
  files: number
  bytes: number
}
type MutableExclusionBreakdown = { [K in AdoptionExclusionReason]: MutableExclusionCounts }

interface IncludedFile {
  readonly relPath: string
  readonly bytes: number
  readonly digest: Digest
  readonly text: string | undefined
}

/** One included legacy file with its candidate-relative path and inferred content role. */
export interface AdoptedFile extends IncludedFile {
  readonly candidateRelativePath: string
  readonly role: AdoptionContentRole
}

/** One scanned candidate with the exact files and project groups behind its anonymous preview. */
export interface AdoptionCandidateSnapshot {
  readonly preview: AdoptionCandidatePreview
  readonly rootAbsolute: string
  readonly candidateRel: string
  readonly files: readonly AdoptedFile[]
  readonly projectGroups: readonly AdoptionProjectGroup<AdoptedFile>[]
}

/** Anonymous adoption preview together with in-package file details for confirmed commits. */
export interface DetailedAdoptionScan {
  readonly result: AdoptionScanResult
  readonly candidates: readonly AdoptionCandidateSnapshot[]
}

interface CandidateDraft {
  readonly path: string
  readonly core: Omit<AdoptionCandidatePreview, 'childCandidateIds'>
  readonly files: readonly AdoptedFile[]
  readonly projectGroups: readonly AdoptionProjectGroup<AdoptedFile>[]
}

interface RootScanResult {
  readonly candidates: readonly AdoptionCandidatePreview[]
  readonly candidateSnapshots: readonly AdoptionCandidateSnapshot[]
  readonly includedFiles: readonly IncludedFile[]
  readonly unassignedFiles: readonly AdoptedFile[]
  readonly exclusions: AdoptionExclusionSummary
}

function emptyExclusionBreakdown(): MutableExclusionBreakdown {
  return {
    hidden: { directories: 0, files: 0, bytes: 0 },
    'program-environment': { directories: 0, files: 0, bytes: 0 },
    cache: { directories: 0, files: 0, bytes: 0 },
    backup: { directories: 0, files: 0, bytes: 0 },
    temporary: { directories: 0, files: 0, bytes: 0 },
    'active-case-package': { directories: 0, files: 0, bytes: 0 },
    'system-file': { directories: 0, files: 0, bytes: 0 },
    symlink: { directories: 0, files: 0, bytes: 0 },
    unreadable: { directories: 0, files: 0, bytes: 0 },
  }
}

function addExclusion(
  breakdown: MutableExclusionBreakdown,
  reason: AdoptionExclusionReason,
  counts: AdoptionExclusionCounts,
): void {
  const target = breakdown[reason]
  target.directories += counts.directories
  target.files += counts.files
  target.bytes += counts.bytes
}

function summarizeExclusions(breakdown: MutableExclusionBreakdown): AdoptionExclusionSummary {
  let directories = 0
  let files = 0
  let bytes = 0
  for (const reason of ADOPTION_EXCLUSION_REASONS) {
    const counts = breakdown[reason]
    directories += counts.directories
    files += counts.files
    bytes += counts.bytes
  }
  return { directories, files, bytes, reasons: { ...breakdown } }
}

function mergeExclusions(summaries: readonly AdoptionExclusionSummary[]): AdoptionExclusionSummary {
  const reasons = emptyExclusionBreakdown()
  for (const summary of summaries) {
    for (const reason of ADOPTION_EXCLUSION_REASONS) {
      const source = summary.reasons[reason]
      const target = reasons[reason]
      target.directories += source.directories
      target.files += source.files
      target.bytes += source.bytes
    }
  }
  return summarizeExclusions(reasons)
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw new AdoptionScanError('SCAN_ABORTED', '旧案件扫描已取消')
  }
}

function ownerOf(relPath: string, candidateRoots: ReadonlySet<string>): string | undefined {
  let current = relPath
  for (;;) {
    const slash = current.lastIndexOf('/')
    current = slash === -1 ? '' : current.slice(0, slash)
    if (candidateRoots.has(current)) return current
    if (current === '') return undefined
  }
}

function isArtifactIndexPath(relPath: string): boolean {
  return relPath === 'artifacts/index.json' || relPath.endsWith('/artifacts/index.json')
}

function hasWorkflowRunsSegment(relPath: string): boolean {
  const slash = relPath.lastIndexOf('/')
  if (slash === -1) return false
  return relPath.slice(0, slash).split('/').includes('workflow-runs')
}

function directoryEvidence(entries: readonly Dirent[]): { candidate: boolean; manifest: boolean } {
  let candidate = false
  let manifest = false
  for (const entry of entries) {
    if (entry.isFile()) {
      if (entry.name === '_matter-log.md') candidate = true
      else if (entry.name === 'workbench-case.json') {
        candidate = true
        manifest = true
      }
    } else if (entry.isDirectory() && (entry.name === 'workflow-runs' || entry.name === 'artifacts')) {
      candidate = true
    }
  }
  return { candidate, manifest }
}

function resolveReference(
  logRelPath: string,
  ref: string,
  rootAbsolute: string,
  included: ReadonlyMap<string, IncludedFile>,
): boolean {
  const slash = logRelPath.lastIndexOf('/')
  const logDirRel = slash === -1 ? '' : logRelPath.slice(0, slash)
  const normalized = ref.replaceAll('\\', '/')
  const targetAbsolute = isAbsolute(normalized)
    ? resolve(normalized)
    : resolve(rootAbsolute, logDirRel, normalized)
  const targetRel = relative(rootAbsolute, targetAbsolute).split(sep).join('/')
  return included.has(targetRel)
}

async function readIncludedFile(
  absolutePath: string,
  buffer: Buffer,
  captureText: boolean,
): Promise<{ readonly bytes: number; readonly digest: Digest; readonly text: string | undefined }> {
  const handle = await open(absolutePath, OPEN_READ_FLAGS)
  try {
    const hash = createHash('sha256')
    const chunks: Buffer[] = []
    let bytes = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      const chunk = buffer.subarray(0, bytesRead)
      hash.update(chunk)
      if (captureText) chunks.push(Buffer.from(chunk))
      bytes += bytesRead
    }
    return {
      bytes,
      digest: brandString<Digest>(`sha256:${hash.digest('hex')}`),
      text: captureText ? Buffer.concat(chunks).toString('utf8') : undefined,
    }
  } finally {
    await handle.close()
  }
}

async function measureExcludedTree(
  absoluteDirectory: string,
  signal?: AbortSignal,
): Promise<AdoptionExclusionCounts> {
  const counts = { directories: 1, files: 0, bytes: 0 }
  const stack: string[] = [absoluteDirectory]
  while (stack.length > 0) {
    checkAborted(signal)
    const current = stack.pop() as string
    let entries: Dirent[]
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch (_unreadableDirectory) {
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        counts.files += 1
        continue
      }
      if (entry.isDirectory()) {
        counts.directories += 1
        stack.push(join(current, entry.name))
        continue
      }
      counts.files += 1
      try {
        counts.bytes += (await lstat(join(current, entry.name))).size
      } catch (_entryVanished) {
        // A file that disappears after readdir contributes its file count without a known size.
      }
    }
  }
  return counts
}

function fingerprintOf(files: readonly AdoptedFile[]): Digest {
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(file.candidateRelativePath)
    hash.update('\0')
    hash.update(file.digest)
    hash.update('\0')
    hash.update(String(file.bytes))
    hash.update('\n')
  }
  return brandString<Digest>(`sha256:${hash.digest('hex')}`)
}

function candidatePreviewId(rootAbsolute: string, candidateRel: string, fingerprint: Digest): AdoptionPreviewId {
  const hash = createHash('sha256')
  hash.update('patent-case-adoption/candidate/v1\0')
  hash.update(rootAbsolute)
  hash.update('\0')
  hash.update(candidateRel)
  hash.update('\0')
  hash.update(fingerprint)
  return brandString<AdoptionPreviewId>(`preview_${hash.digest('hex').slice(0, 16)}`)
}

function makeProjectHint(
  group: AdoptionProjectGroup<AdoptedFile>,
): AdoptionProjectHint {
  return {
    previewId: group.previewId,
    kind: group.kind,
    files: group.files.length,
    bytes: sumBytes(group.files),
    contentRoles: roleCountsOf(group.files),
    requiresUserConfirmation: true,
  }
}

function buildProjectHints(groups: readonly AdoptionProjectGroup<AdoptedFile>[]): readonly AdoptionProjectHint[] {
  return groups.map(group => makeProjectHint(group))
}

function topLevelDirectoriesOf(ownedFiles: readonly AdoptedFile[]): ReadonlySet<string> {
  const dirs = new Set<string>()
  for (const file of ownedFiles) {
    const slash = file.candidateRelativePath.indexOf('/')
    if (slash !== -1) dirs.add(file.candidateRelativePath.slice(0, slash))
  }
  return dirs
}

async function prepareRoots(roots: readonly string[]): Promise<string[]> {
  if (roots.length === 0) {
    throw new AdoptionScanError('INVALID_OPTIONS', '至少需要一个旧案件根目录')
  }
  const prepared: string[] = []
  const seen = new Set<string>()
  for (const root of roots) {
    if (root.trim().length === 0) {
      throw new AdoptionScanError('ROOT_INVALID', '旧案件根目录不能为空')
    }
    const absolute = resolve(root)
    if (seen.has(absolute)) continue
    seen.add(absolute)
    let info: Stats
    try {
      info = await stat(absolute)
    } catch (error) {
      if (isENOENT(error)) {
        throw new AdoptionScanError('ROOT_NOT_FOUND', `旧案件根目录不存在：${absolute}`)
      }
      throw new AdoptionScanError('ROOT_UNREADABLE', `旧案件根目录不可读取：${absolute}`, { cause: error })
    }
    if (!info.isDirectory()) {
      throw new AdoptionScanError('ROOT_NOT_DIRECTORY', `旧案件根目录不是目录：${absolute}`)
    }
    prepared.push(absolute)
  }
  return prepared
}

interface TraversalState {
  readonly rootAbsolute: string
  readonly signal: AbortSignal | undefined
  readonly buffer: Buffer
  readonly files: IncludedFile[]
  readonly candidateRoots: Set<string>
  readonly manifestRoots: Set<string>
  readonly unreadableLogs: string[]
  readonly unreadableIndexes: string[]
  readonly exclusions: MutableExclusionBreakdown
}

async function readIncludedEntry(state: TraversalState, relPath: string, entryName: string): Promise<void> {
  const captureText = entryName === '_matter-log.md' || isArtifactIndexPath(relPath)
  try {
    const read = await readIncludedFile(join(state.rootAbsolute, relPath), state.buffer, captureText)
    state.files.push({ relPath, bytes: read.bytes, digest: read.digest, text: read.text })
  } catch (_readFailed) {
    addExclusion(state.exclusions, 'unreadable', { directories: 0, files: 1, bytes: 0 })
    if (entryName === '_matter-log.md') state.unreadableLogs.push(relPath)
    if (isArtifactIndexPath(relPath)) state.unreadableIndexes.push(relPath)
  }
}

async function scanDirectory(state: TraversalState, dirRel: string): Promise<void> {
  checkAborted(state.signal)
  const directoryAbs = dirRel === '' ? state.rootAbsolute : join(state.rootAbsolute, dirRel)
  let entries: Dirent[]
  try {
    entries = await readdir(directoryAbs, { withFileTypes: true })
  } catch (error) {
    if (dirRel === '') {
      throw new AdoptionScanError('ROOT_UNREADABLE', `旧案件根目录不可读取：${state.rootAbsolute}`, { cause: error })
    }
    addExclusion(state.exclusions, 'unreadable', { directories: 1, files: 0, bytes: 0 })
    return
  }
  entries.sort((left, right) => compareText(left.name, right.name))
  const evidence = directoryEvidence(entries)
  if (evidence.candidate) {
    state.candidateRoots.add(dirRel)
    if (evidence.manifest) state.manifestRoots.add(dirRel)
  }
  for (const entry of entries) {
    checkAborted(state.signal)
    const relPath = dirRel === '' ? entry.name : `${dirRel}/${entry.name}`
    if (entry.isSymbolicLink()) {
      addExclusion(state.exclusions, 'symlink', { directories: 0, files: 1, bytes: 0 })
      continue
    }
    if (entry.isDirectory()) {
      const reason = exclusionReasonForDirectory(relPath.split('/'))
      if (reason !== undefined) {
        addExclusion(state.exclusions, reason, await measureExcludedTree(join(state.rootAbsolute, relPath), state.signal))
        continue
      }
      await scanDirectory(state, relPath)
      continue
    }
    if (!entry.isFile()) {
      addExclusion(state.exclusions, 'unreadable', { directories: 0, files: 1, bytes: 0 })
      continue
    }
    const lowerName = entry.name.toLowerCase()
    if (SYSTEM_FILE_NAMES.has(lowerName)) {
      addExclusion(state.exclusions, 'system-file', { directories: 0, files: 1, bytes: 0 })
      continue
    }
    if (TEMPORARY_FILE_RE.test(entry.name)) {
      addExclusion(state.exclusions, 'temporary', { directories: 0, files: 1, bytes: 0 })
      continue
    }
    if (entry.name.startsWith('.')) {
      addExclusion(state.exclusions, 'hidden', { directories: 0, files: 1, bytes: 0 })
      continue
    }
    await readIncludedEntry(state, relPath, entry.name)
  }
}

async function traverseRoot(rootAbsolute: string, signal?: AbortSignal): Promise<TraversalState> {
  const state: TraversalState = {
    rootAbsolute,
    signal,
    buffer: Buffer.allocUnsafe(SCAN_CHUNK_BYTES),
    files: [],
    candidateRoots: new Set<string>(),
    manifestRoots: new Set<string>(),
    unreadableLogs: [],
    unreadableIndexes: [],
    exclusions: emptyExclusionBreakdown(),
  }
  await scanDirectory(state, '')
  if (state.candidateRoots.size === 0) {
    const rootEntries = await readdir(rootAbsolute, { withFileTypes: true })
    if (rootEntries.some(entry => entry.isDirectory() && CANDIDATE_LAYOUT_DIRECTORY_NAMES.has(entry.name))) {
      state.candidateRoots.add('')
    }
  }
  return state
}

function assignAdoptedFiles(
  files: readonly IncludedFile[],
  candidateSet: ReadonlySet<string>,
): { readonly filesByCandidate: Map<string, AdoptedFile[]>; readonly unassignedFiles: AdoptedFile[] } {
  const filesByCandidate = new Map<string, AdoptedFile[]>()
  const unassignedFiles: AdoptedFile[] = []
  for (const file of files) {
    const owner = ownerOf(file.relPath, candidateSet)
    const candidateRelativePath = owner === undefined || owner === ''
      ? file.relPath
      : file.relPath.slice(owner.length + 1)
    const adopted: AdoptedFile = {
      ...file,
      candidateRelativePath,
      role: classifyAdoptionContentRole(candidateRelativePath),
    }
    if (owner === undefined) {
      unassignedFiles.push(adopted)
      continue
    }
    const existing = filesByCandidate.get(owner)
    if (existing === undefined) filesByCandidate.set(owner, [adopted])
    else existing.push(adopted)
  }
  return { filesByCandidate, unassignedFiles }
}

function buildCandidateCore(
  rootAbsolute: string,
  candidateRel: string,
  ownedFiles: readonly AdoptedFile[],
  state: TraversalState,
  candidateSet: ReadonlySet<string>,
  includedByRelPath: ReadonlyMap<string, IncludedFile>,
): {
  readonly core: Omit<AdoptionCandidatePreview, 'childCandidateIds'>
  readonly files: readonly AdoptedFile[]
  readonly projectGroups: readonly AdoptionProjectGroup<AdoptedFile>[]
} {
  const sortedOwned = [...ownedFiles].sort((left, right) => compareText(left.candidateRelativePath, right.candidateRelativePath))
  const fingerprint = fingerprintOf(sortedOwned)
  const previewId = candidatePreviewId(rootAbsolute, candidateRel, fingerprint)
  const hasManifest = state.manifestRoots.has(candidateRel)
  const projectGroups = projectGroupsOf(sortedOwned, candidateRel, previewId, hasManifest)
  const dedup = dedupStats(ownedFiles)
  const readableLogs = ownedFiles.filter(file => file.candidateRelativePath === '_matter-log.md')
  let structuredEntries = 0
  let legacyEntries = 0
  let unparsedLines = 0
  let artifactTotal = 0
  let artifactFound = 0
  let supersedeTotal = 0
  let supersedeFound = 0
  for (const log of readableLogs) {
    const analysis = parseMatterLog(log.text as string)
    structuredEntries += analysis.structuredEntries
    legacyEntries += analysis.legacyEntries
    unparsedLines += analysis.unparsedLines
    for (const entry of analysis.entries) {
      for (const artifact of entry.artifacts) {
        artifactTotal += 1
        if (resolveReference(log.relPath, artifact, rootAbsolute, includedByRelPath)) artifactFound += 1
      }
      for (const supersede of entry.supersedes) {
        supersedeTotal += 1
        if (resolveReference(log.relPath, supersede, rootAbsolute, includedByRelPath)) supersedeFound += 1
      }
    }
  }
  const unreadableLogCount = state.unreadableLogs.filter(path => ownerOf(path, candidateSet) === candidateRel).length
  const matterLog: AdoptionMatterLogSummary = {
    logs: readableLogs.length + unreadableLogCount,
    bytes: sumBytes(readableLogs),
    structuredEntries,
    legacyEntries,
    unparsedLines,
    unreadable: unreadableLogCount > 0,
  }
  const readableIndexes = ownedFiles.filter(file => isArtifactIndexPath(file.candidateRelativePath))
  let legacyIndexEntries = 0
  const unreadableIndexCount = state.unreadableIndexes.filter(path => ownerOf(path, candidateSet) === candidateRel).length
  let malformedIndexes = unreadableIndexCount
  for (const indexFile of readableIndexes) {
    const parsed = parseLegacyArtifactIndex(indexFile.text as string)
    legacyIndexEntries += parsed.entries.length
    if (parsed.malformed) malformedIndexes += 1
  }
  return {
    core: {
      previewId,
      fingerprint,
      matterId: null,
      areaKind: classifyCandidateAreaKind(candidateRel, topLevelDirectoriesOf(ownedFiles), hasManifest),
      files: ownedFiles.length,
      bytes: sumBytes(ownedFiles),
      uniqueFiles: dedup.uniqueFiles,
      uniqueBytes: dedup.uniqueBytes,
      duplicateFiles: dedup.duplicateFiles,
      duplicateBytes: dedup.duplicateBytes,
      contentRoles: roleCountsOf(ownedFiles),
      projectHints: buildProjectHints(projectGroups),
      matterLog,
      artifactRefs: { total: artifactTotal, found: artifactFound, missing: artifactTotal - artifactFound },
      supersedeRefs: { total: supersedeTotal, found: supersedeFound, missing: supersedeTotal - supersedeFound },
      hasWorkbenchManifest: hasManifest,
      workflowRunFiles: ownedFiles.filter(file => hasWorkflowRunsSegment(file.candidateRelativePath)).length,
      legacyArtifactIndex: {
        files: readableIndexes.length + unreadableIndexCount,
        entries: legacyIndexEntries,
        malformed: malformedIndexes,
      },
      requiresUserConfirmation: true,
    },
    files: sortedOwned,
    projectGroups,
  }
}

function attachChildCandidateIds(
  drafts: readonly CandidateDraft[],
  candidateSet: ReadonlySet<string>,
): AdoptionCandidatePreview[] {
  const childIdsByParent = new Map<string, AdoptionPreviewId[]>()
  for (const draft of drafts) {
    if (draft.path === '') continue
    const parent = ownerOf(draft.path, candidateSet)
    if (parent === undefined) continue
    const children = childIdsByParent.get(parent)
    if (children === undefined) childIdsByParent.set(parent, [draft.core.previewId])
    else children.push(draft.core.previewId)
  }
  return drafts.map((draft): AdoptionCandidatePreview => ({
    ...draft.core,
    childCandidateIds: childIdsByParent.get(draft.path) ?? [],
  }))
}

function buildCandidateDrafts(
  rootAbsolute: string,
  state: TraversalState,
): {
  readonly candidates: readonly AdoptionCandidatePreview[]
  readonly candidateSnapshots: readonly AdoptionCandidateSnapshot[]
  readonly unassignedFiles: readonly AdoptedFile[]
} {
  const candidatePaths = [...state.candidateRoots].sort(compareText)
  const candidateSet: ReadonlySet<string> = new Set(candidatePaths)
  const { filesByCandidate, unassignedFiles } = assignAdoptedFiles(state.files, candidateSet)
  const includedByRelPath = new Map(state.files.map(file => [file.relPath, file]))
  const drafts = candidatePaths.map((candidateRel): CandidateDraft => {
    const built = buildCandidateCore(
      rootAbsolute,
      candidateRel,
      filesByCandidate.get(candidateRel) ?? [],
      state,
      candidateSet,
      includedByRelPath,
    )
    return {
      path: candidateRel,
      core: built.core,
      files: built.files,
      projectGroups: built.projectGroups,
    }
  })
  const candidates = attachChildCandidateIds(drafts, candidateSet)
  const candidateSnapshots = candidates.map((preview, index): AdoptionCandidateSnapshot => {
    const draft = drafts[index] as CandidateDraft
    return {
      preview,
      rootAbsolute,
      candidateRel: draft.path,
      files: draft.files,
      projectGroups: draft.projectGroups,
    }
  })
  return { candidates, candidateSnapshots, unassignedFiles }
}

async function scanSingleRoot(rootAbsolute: string, signal?: AbortSignal): Promise<RootScanResult> {
  const state = await traverseRoot(rootAbsolute, signal)
  const { candidates, candidateSnapshots, unassignedFiles } = buildCandidateDrafts(rootAbsolute, state)
  return {
    candidates,
    candidateSnapshots,
    includedFiles: state.files,
    unassignedFiles,
    exclusions: summarizeExclusions(state.exclusions),
  }
}

function aggregateRootScans(rootScans: readonly RootScanResult[], scannedRoots: number): DetailedAdoptionScan {
  const preview = rootScans.flatMap(scan => scan.candidates)
  const includedFiles = rootScans.flatMap(scan => scan.includedFiles)
  const unassignedFiles = rootScans.flatMap(scan => scan.unassignedFiles)
  const unassignedDedup = dedupStats(unassignedFiles)
  const unassigned: AdoptionUnassignedPreview = {
    files: unassignedFiles.length,
    bytes: sumBytes(unassignedFiles),
    uniqueFiles: unassignedDedup.uniqueFiles,
    uniqueBytes: unassignedDedup.uniqueBytes,
    duplicateFiles: unassignedDedup.duplicateFiles,
    duplicateBytes: unassignedDedup.duplicateBytes,
    contentRoles: roleCountsOf(unassignedFiles),
    requiresUserConfirmation: true,
  }
  let previewFiles = 0
  let previewBytes = 0
  let previewUniqueFiles = 0
  let previewUniqueBytes = 0
  let previewDuplicateFiles = 0
  let previewDuplicateBytes = 0
  for (const candidate of preview) {
    previewFiles += candidate.files
    previewBytes += candidate.bytes
    previewUniqueFiles += candidate.uniqueFiles
    previewUniqueBytes += candidate.uniqueBytes
    previewDuplicateFiles += candidate.duplicateFiles
    previewDuplicateBytes += candidate.duplicateBytes
  }
  const workspaceUniqueBytes = dedupStats(includedFiles).uniqueBytes
  const estimatedObjectBytes = previewUniqueBytes + unassigned.uniqueBytes
  const space: AdoptionSpaceSummary = {
    includedFiles: previewFiles + unassigned.files,
    includedBytes: previewBytes + unassigned.bytes,
    estimatedObjectFiles: previewUniqueFiles + unassigned.uniqueFiles,
    estimatedObjectBytes,
    workspaceUniqueBytes,
    crossCaseDuplicateBytes: estimatedObjectBytes - workspaceUniqueBytes,
    duplicateFiles: previewDuplicateFiles + unassigned.duplicateFiles,
    duplicateBytes: previewDuplicateBytes + unassigned.duplicateBytes,
  }
  const data = {
    scannerVersion: ADOPTION_SCANNER_VERSION,
    scannedRoots,
    candidateCount: preview.length,
    preview,
    unassigned,
    space,
    exclusions: mergeExclusions(rootScans.map(scan => scan.exclusions)),
  } satisfies Omit<AdoptionScanResult, 'validation'>
  const validation = validateAdoptionScanResult({ ...data, validation: { passed: true, failures: [] } })
  return {
    result: { ...data, validation },
    candidates: rootScans.flatMap(scan => scan.candidateSnapshots),
  }
}

/**
 * Scan one legacy work root without modifying it and return an anonymous adoption preview.
 * @param root - Work root containing zero or more legacy case directories.
 * @param options - Optional cancellation signal checked between filesystem reads.
 * @returns Path-free candidate, unassigned, exclusion, space, and validation preview.
 */
export async function scanLegacyWorkspace(root: string, options: AdoptionScanOptions = {}): Promise<AdoptionScanResult> {
  return scanLegacyWorkspaces([root], options)
}

/**
 * Scan one or more legacy work roots without modifying them and merge their anonymous previews.
 * @param roots - Work roots whose candidate cases and unassigned files are previewed.
 * @param options - Optional cancellation signal checked between filesystem reads.
 * @returns Path-free candidate, unassigned, exclusion, space, and validation preview.
 */
export async function scanLegacyWorkspaces(
  roots: readonly string[],
  options: AdoptionScanOptions = {},
): Promise<AdoptionScanResult> {
  return (await scanLegacyWorkspacesDetailed(roots, options)).result
}

/**
 * Scan legacy work roots and retain in-package file details for one confirmed candidate.
 * @param roots - Work roots whose candidate cases and unassigned files are inspected.
 * @param options - Optional cancellation signal checked between filesystem reads.
 * @returns The public preview plus exact candidate files and project groups for adoption.
 */
export async function scanLegacyWorkspacesDetailed(
  roots: readonly string[],
  options: AdoptionScanOptions = {},
): Promise<DetailedAdoptionScan> {
  checkAborted(options.signal)
  const preparedRoots = await prepareRoots(roots)
  const rootScans: RootScanResult[] = []
  for (const rootAbsolute of preparedRoots) {
    rootScans.push(await scanSingleRoot(rootAbsolute, options.signal))
  }
  return aggregateRootScans(rootScans, preparedRoots.length)
}
