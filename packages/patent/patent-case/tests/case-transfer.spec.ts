import { describe, expect, it } from 'vitest'
import {
  observeCaseTransfer,
  type CaseTransferFacts,
  type CaseTransferState,
} from '../src/case-transfer.ts'

const base: CaseTransferFacts = {
  isUbiquitous: true,
  downloadStatus: 'current',
  isDownloading: false,
  isUploaded: false,
  isUploading: false,
  hasUnresolvedConflicts: false,
}

describe('case transfer observation', () => {
  it.each<[Partial<CaseTransferFacts>, CaseTransferState]>([
    [{ isUbiquitous: null }, 'unknown'],
    [{ isUbiquitous: false }, 'local-only'],
    [{ hasUnresolvedConflicts: true }, 'conflict'],
    [{ isDownloading: true, downloadStatus: 'not-downloaded' }, 'downloading'],
    [{ isDownloading: null, downloadStatus: 'not-downloaded' }, 'waiting-for-download'],
    [{ isDownloading: null, downloadStatus: 'downloaded' }, 'downloaded-stale'],
    [{ isDownloading: null, downloadStatus: 'unknown' }, 'unknown'],
    [{ isUploaded: true }, 'system-reported-uploaded'],
    [{ isUploading: true }, 'uploading'],
    [{}, 'ready-locally'],
  ])('classifies %o as %s without claiming remote delivery', (change, expected) => {
    const facts = { ...base, ...change }
    expect(observeCaseTransfer(facts)).toEqual({
      state: expected,
      remoteAvailability: 'unconfirmed',
      facts,
    })
  })
})
