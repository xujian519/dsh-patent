/** Transfer-neutral file access and observations for portable patent-case storage. */

/** Filesystem entry kinds relevant to immutable case-package traversal. */
export type CaseTransferEntryKind = 'file' | 'directory' | 'other'

/** One directory entry without following symbolic links. */
export interface CaseTransferDirectoryEntry {
  readonly name: string
  readonly kind: CaseTransferEntryKind
}

/** Filesystem view of one exact path without following a final symbolic link. */
export type CaseTransferPathKind = CaseTransferEntryKind | 'missing'

/** File operations required by immutable case-package storage. */
export interface CasePackageFileSystem {
  /** Read one complete file after any backend-specific coordination, stopping above maxBytes before allocating more. */
  readFile(path: string, maxBytes: number): Promise<Uint8Array>
  /** Enumerate one directory without following entries. */
  readDirectory(path: string): Promise<readonly CaseTransferDirectoryEntry[]>
  /** Inspect one path without following a final symbolic link. */
  inspectPath(path: string): Promise<CaseTransferPathKind>
  /** Publish complete content at a new path without replacing an existing file. */
  publishImmutableFile(path: string, content: string | Uint8Array, stagingDir: string): Promise<boolean>
}

/** Download state reported by a file provider for one local item. */
export type CaseTransferDownloadStatus = 'current' | 'downloaded' | 'not-downloaded' | 'unknown'

/** Facts reported by the storage provider; they do not establish remote delivery. */
export interface CaseTransferFacts {
  readonly isUbiquitous: boolean | null
  readonly downloadStatus: CaseTransferDownloadStatus
  readonly isDownloading: boolean | null
  readonly isUploaded: boolean | null
  readonly isUploading: boolean | null
  readonly hasUnresolvedConflicts: boolean | null
}

/** Product-safe transfer state derived only from locally observable provider facts. */
export type CaseTransferState =
  | 'local-only'
  | 'waiting-for-download'
  | 'downloading'
  | 'downloaded-stale'
  | 'ready-locally'
  | 'uploading'
  | 'system-reported-uploaded'
  | 'conflict'
  | 'unknown'

/** Locally observed transfer facts with an explicit statement that remote availability is unconfirmed. */
export interface CaseTransferObservation {
  readonly state: CaseTransferState
  readonly remoteAvailability: 'unconfirmed'
  readonly facts: CaseTransferFacts
}

/** Outcome of asking the file provider to make an item available locally. */
export type CaseDownloadRequestOutcome =
  | 'local-only'
  | 'already-current'
  | 'already-downloading'
  | 'requested'
  | 'unknown'

/** Accepted download request and a fresh, possibly unchanged, local observation. */
export interface CaseDownloadRequestResult {
  readonly outcome: CaseDownloadRequestOutcome
  readonly observation: CaseTransferObservation
}

/** Storage capabilities for a folder whose transfer provider exposes download and upload hints. */
export interface CaseTransferFileSystem extends CasePackageFileSystem {
  /** Observe local provider facts without claiming another device has the item. */
  inspectTransfer(path: string): Promise<CaseTransferObservation>
  /** Ask the provider to download the current item, then re-observe its local facts. */
  requestDownload(path: string): Promise<CaseDownloadRequestResult>
}

/**
 * Derive a display-safe state without treating an absent upload hint as remote delivery.
 * @param facts - Facts observed from the storage provider.
 * @returns A state plus the invariant that remote availability remains unconfirmed.
 */
export function observeCaseTransfer(facts: CaseTransferFacts): CaseTransferObservation {
  return {
    state: deriveCaseTransferState(facts),
    remoteAvailability: 'unconfirmed',
    facts,
  }
}

function deriveCaseTransferState(facts: CaseTransferFacts): CaseTransferState {
  if (facts.isUbiquitous === null) return 'unknown'
  if (!facts.isUbiquitous) return 'local-only'
  if (facts.hasUnresolvedConflicts === true) return 'conflict'
  if (facts.isDownloading === true) return 'downloading'
  if (facts.downloadStatus === 'not-downloaded') return 'waiting-for-download'
  if (facts.downloadStatus === 'downloaded') return 'downloaded-stale'
  if (facts.downloadStatus !== 'current') return 'unknown'
  if (facts.isUploaded === true) return 'system-reported-uploaded'
  if (facts.isUploading === true) return 'uploading'
  return 'ready-locally'
}
