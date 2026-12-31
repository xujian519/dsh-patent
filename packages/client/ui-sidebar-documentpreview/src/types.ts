/** Document preview configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Retained PDF limits; pending conversions share cancellation by reader lifetime. */
export interface OfficeLimits {
  /** Maximum retained completed PDFs. */
  maxCachedEntries: number
  /** Maximum retained PDF bytes, counted by each Blob's size. */
  maxCachedBytes: number
  /** Maximum unsettled Host conversion RPCs, including cancellation teardown. */
  maxPending: number
  /** Maximum readers including source and renderer metadata lookups. */
  maxReaders: number
  /** Milliseconds for the authorization and version checks of one remote execution-host file, before conversion. */
  remoteReadTimeoutMs: number
}

/** Browser spreadsheet parser and dense cell allocation limits. */
export interface ExcelLimits {
  /** Maximum source file bytes. */
  maxBytes: number
  /** Maximum combined rectangular cell area across worksheets. */
  maxCells: number
  /** Maximum parser Worker lifetime in milliseconds. */
  timeoutMs: number
  /** Maximum ZIP entries accepted before extraction. */
  maxEntries: number
  /** Maximum uncompressed bytes accepted for one ZIP entry. */
  maxEntryBytes: number
  /** Maximum total uncompressed bytes accepted across all ZIP entries. */
  maxUncompressedBytes: number
}

/** Rich Markdown editor byte thresholds; separate from the Host write cap. */
export interface RichMarkdownLimits {
  /** Soft byte cap above which the editor requires an explicit override. */
  maxBytes: number
  /** Hard byte cap that never opens in the Rich editor. */
  maxOverrideBytes: number
}

/** Read-only Markdown preview policy. */
export interface MarkdownPreviewLimits {
  /** Whether authored HTTP(S) images may load in documents; off by default. */
  allowRemoteImages: boolean
}

/** VibeOffice read-only DOCX preview switch and render watchdog. */
export interface VibeOfficePreviewLimits {
  /** Whether `.docx` previews default to the vendored VibeOffice read-only renderer. */
  enabled: boolean
  /** Milliseconds one DOCX revision may take from iframe mount until the timeout failure view. */
  timeoutMs: number
}

/** Preview limits; Office, Excel, and Rich read their synced Config live, while Markdown and VibeOffice read it on activation. */
export interface DocumentPreviewConfig {
  /** Transient Office conversion reuse within one Client connection. */
  office: Volatile<OfficeLimits>
  /** Browser spreadsheet parser limits. */
  excel: Volatile<ExcelLimits>
  /** Read-only Markdown preview network policy. */
  markdown: Volatile<MarkdownPreviewLimits>
  /** Legacy profile field, accepted for compatibility. Code always opens in the read-only CodeMirror viewer. */
  newFilePreview: Volatile<boolean>
  /** Rich Markdown editor soft and hard byte caps. */
  richMarkdown: Volatile<RichMarkdownLimits>
  /** VibeOffice DOCX preview switch and render watchdog. */
  vibeOfficePreview: Volatile<VibeOfficePreviewLimits>
}
