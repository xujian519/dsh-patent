/**
 * Per-tab Rich Markdown controller: debounced serialization, one write at a
 * time, revision snapshots, own-write echo handling, conflicts, and close guards.
 */
import type { BoundActions } from '@deepseek-ai/dsh-client-store'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceFileStat } from '@deepseek-ai/dsh-api-workspace-files/types'
import type { DecodedMarkdown } from './codec.ts'
import { decodeMarkdown, ownBytes } from './codec.ts'
import type { RichSizeLimits } from './gate.ts'
import type { RichConflict, RichSaveFailure, RichStore } from './store.ts'
import type { DocumentFileBytes, SessionFile, WriteWorkspaceFileBytes } from '../rpc.ts'

/** Serializer input for one dirty revision. */
export interface RichSerializeInput {
  readonly baseBytes: Uint8Array<ArrayBuffer>
  readonly baseCanonical: string
  readonly limits: RichSizeLimits
  readonly sizeOverride: boolean
}

/** Serializer outcome for one dirty revision. */
export type RichSerializeResult =
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer>; readonly canonical: string }
  | {
    readonly ok: false
    readonly message: string
    /** Edited canonical body retained even when verification refused the bytes. */
    readonly draftBody?: string
    /** Soft byte cap that blocked saving unless the tab overrides it. */
    readonly softLimit?: number
  }

/** A mounted editor's synchronous serialization surface. */
export interface RichSerializer {
  /**
   * Serialize the live editor document into candidate bytes after reconcile,
   * gate, and round-trip proof verification.
   * @param input - current baseline and limits.
   * @returns candidate bytes and canonical Markdown, or a fail-closed message.
   */
  serialize(input: RichSerializeInput): RichSerializeResult
}

/** Generic document-owner callbacks supplied by the body or banner while mounted. */
export interface RichDocumentBridge {
  /**
   * Adopt written bytes and version into the owning Text store.
   * @param file - written bytes and version.
   */
  readonly adoptBytes: (file: DocumentFileBytes) => void
  /**
   * Hold or release automatic refresh for this tab.
   * @param held - whether refresh is held.
   */
  readonly setRefreshHeld: (held: boolean) => void
  /** Re-read the document through the owner's reload path. */
  readonly reloadDocument: () => void
}

/** Outcome of a save request. */
export type RichSaveOutcome =
  | { readonly kind: 'saved'; readonly version: string }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'serialization-failed'; readonly message: string }
  | { readonly kind: 'failed'; readonly failure: RichSaveFailure }
  | { readonly kind: 'no-document' }

/** Injected Host calls used by the controller. */
export interface RichControllerDeps {
  /** Bound Rich store actions for the current session. */
  readonly actions: BoundActions<RichStore>
  /** Version-guarded complete-byte writer. */
  readonly write: WriteWorkspaceFileBytes
  /** Fresh metadata stat used when overwriting after an explicit conflict confirmation. */
  readonly stat: (file: SessionFile, signal?: AbortSignal) => Promise<RemoteResult<WorkspaceFileStat>>
  /** Rich editor byte thresholds. */
  readonly limits: RichSizeLimits
  /** Debounce delay before serializing edits; defaults to 300 ms. */
  readonly debounceMs?: number
}

interface TabRuntime {
  target: SessionFile
  document: DecodedMarkdown
  baseBytes: Uint8Array<ArrayBuffer>
  baseCanonical: string
  baseVersion: string
  baseAbsolutePath: string
  draftBytes: Uint8Array<ArrayBuffer>
  draftCanonical: string
  draftRevision: number
  serializedRevision: number
  savedRevision: number
  dirty: boolean
  saving: boolean
  serializationFailure: string | null
  serializationSoftLimit: number | null
  unverifiedBody: string | null
  saveFailure: RichSaveFailure | null
  conflict: RichConflict | null
  closeRequested: boolean
  sizeOverride: boolean
  timer: ReturnType<typeof setTimeout> | null
  serializer: RichSerializer | null
  savePromise: Promise<RichSaveOutcome> | null
  saveAbort: AbortController | null
  saveAttempt: number
  justWrittenVersion: string | null
  pendingMetaVersion: string | null
  held: boolean
}

const DEFAULT_DEBOUNCE_MS = 300

/** Owns Rich tabs' runtime queues and projects their state into the Rich store. */
export class RichController {
  private readonly tabs = new Map<TabId, TabRuntime>()
  private readonly bridges = new Map<TabId, RichDocumentBridge[]>()
  private readonly holds = new Map<TabId, boolean>()
  private readonly overrides = new Map<TabId, boolean>()
  private readonly resetEpochs = new Map<TabId, number>()
  private readonly retained = new Map<TabId, { readonly signal: AbortSignal; readonly listener: () => void }>()
  private disposed = false

  /** @param deps - store actions, Host calls, and thresholds. */
  constructor(private readonly deps: RichControllerDeps) {}

  /**
   * Open or reconcile the Rich baseline for one tab's incoming bytes.
   * @param tabId - owning tab.
   * @param target - Session and path used for writes.
   * @param file - bytes with their same-read version and absolute path.
   * @param document - decoded codec facts of those bytes.
   * @param baseCanonical - canonical serialization of the unopened body.
   * @returns whether the baseline opened, restored an existing draft, or conflicted.
   */
  openDocument(
    tabId: TabId,
    target: SessionFile,
    file: { readonly data: Uint8Array<ArrayBuffer>; readonly version: string; readonly absolutePath: string },
    document: DecodedMarkdown,
    baseCanonical: string,
  ): 'opened' | 'restored' | 'conflict' {
    const existing = this.tabs.get(tabId)
    if (existing !== undefined) {
      existing.target = target
      if (existing.baseVersion === file.version) return 'restored'
      if (this.isBlocking(existing)) {
        this.setConflict(existing, tabId, file.version)
        return 'conflict'
      }
      const keepOverride = existing.sizeOverride
      this.clearTimer(existing)
      const next = this.createRuntime(target, file, document, baseCanonical, keepOverride)
      this.tabs.set(tabId, next)
      this.publish(next, tabId)
      this.syncHold(tabId)
      return 'opened'
    }
    const runtime = this.createRuntime(target, file, document, baseCanonical, this.overrides.get(tabId) === true)
    this.tabs.set(tabId, runtime)
    this.publish(runtime, tabId)
    this.syncHold(tabId)
    return 'opened'
  }

  /**
   * Attach the generic document-owner callbacks for a tab.
   * @param tabId - owning tab.
   * @param bridge - callbacks from the mounted body or banner.
   * @returns disposer removing this bridge only if it is still the current one.
   */
  attachBridge(tabId: TabId, bridge: RichDocumentBridge): () => void {
    const stack = this.bridges.get(tabId) ?? []
    stack.push(bridge)
    this.bridges.set(tabId, stack)
    this.syncHold(tabId, true)
    return () => {
      const current = this.bridges.get(tabId)
      if (current === undefined) return
      const index = current.lastIndexOf(bridge)
      if (index === -1) return
      current.splice(index, 1)
      if (current.length === 0) this.bridges.delete(tabId)
      this.syncHold(tabId, true)
    }
  }

  /** Active generic owner bridge for one tab, preferring the most recently mounted component. */
  private bridgeOf(tabId: TabId): RichDocumentBridge | undefined {
    const stack = this.bridges.get(tabId)
    return stack === undefined ? undefined : stack[stack.length - 1]
  }

  /**
   * Retain a tab's runtime until its record's abort signal fires.
   * @param tabId - owning tab.
   * @param signal - tab-record lifetime.
   */
  retain(tabId: TabId, signal: AbortSignal): void {
    if (signal.aborted) { this.forget(tabId); return }
    if (this.retained.has(tabId)) return
    const listener = (): void => { this.forget(tabId) }
    this.retained.set(tabId, { signal, listener })
    signal.addEventListener('abort', listener, { once: true })
  }

  /**
   * Record one user edit immediately and schedule debounced serialization.
   * @param tabId - owning tab.
   */
  editStarted(tabId: TabId): void {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined) return
    runtime.draftRevision += 1
    runtime.dirty = runtime.draftRevision > runtime.savedRevision
    runtime.serializationFailure = null
    runtime.serializationSoftLimit = null
    this.patch(tabId, {
      draftRevision: runtime.draftRevision,
      dirty: runtime.dirty,
      serializationFailure: null,
      serializationSoftLimit: null,
    })
    this.syncHold(tabId)
    this.scheduleSerialization(tabId, runtime)
  }

  /**
   * Register the mounted editor's synchronous serializer for a tab.
   * @param tabId - owning tab.
   * @param serializer - mounted serializer.
   * @returns disposer clearing the serializer only when it is still registered.
   */
  registerSerializer(tabId: TabId, serializer: RichSerializer): () => void {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined) return () => {}
    runtime.serializer = serializer
    return () => {
      if (runtime.serializer === serializer) runtime.serializer = null
    }
  }

  /**
   * Serialize the current revision synchronously, clearing any pending timer.
   * @param tabId - owning tab.
   * @returns true when the current revision has a proven draft and no failure.
   */
  flushSerialization(tabId: TabId): boolean {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined) return false
    this.clearTimer(runtime)
    if (runtime.serializedRevision === runtime.draftRevision && runtime.serializationFailure === null) return true
    if (runtime.serializer === null) {
      runtime.serializationFailure = 'serializer-unavailable'
      runtime.serializationSoftLimit = null
      this.patch(tabId, {
        serializationFailure: runtime.serializationFailure,
        serializationSoftLimit: null,
      })
      this.syncHold(tabId)
      return false
    }
    const revision = runtime.draftRevision
    this.patch(tabId, { serializing: true })
    let result: RichSerializeResult
    try {
      result = runtime.serializer.serialize({
        baseBytes: runtime.baseBytes,
        baseCanonical: runtime.baseCanonical,
        limits: this.deps.limits,
        sizeOverride: runtime.sizeOverride,
      })
    } catch (error: unknown) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    if (runtime.draftRevision !== revision) {
      this.patch(tabId, { serializing: false })
      return false
    }
    if (!result.ok) {
      runtime.serializationFailure = result.message
      runtime.serializationSoftLimit = result.softLimit ?? null
      if (result.draftBody !== undefined) runtime.unverifiedBody = result.draftBody
      this.patch(tabId, {
        serializing: false,
        serializationFailure: result.message,
        serializationSoftLimit: runtime.serializationSoftLimit,
      })
      this.syncHold(tabId)
      return false
    }
    runtime.draftBytes = ownBytes(result.bytes)
    runtime.draftCanonical = result.canonical
    runtime.serializedRevision = revision
    runtime.serializationFailure = null
    runtime.serializationSoftLimit = null
    runtime.unverifiedBody = null
    runtime.dirty = runtime.draftRevision > runtime.savedRevision
    this.patch(tabId, {
      serializing: false,
      serializationFailure: null,
      serializationSoftLimit: null,
      draftBytes: runtime.draftBytes,
      draftCanonical: runtime.draftCanonical,
      serializedRevision: revision,
      dirty: runtime.dirty,
    })
    this.syncHold(tabId)
    return true
  }

  /**
   * Save the current proven draft; a newer revision stays dirty after the old
   * snapshot commits. Only one write is in flight per tab.
   * @param tabId - owning tab.
   * @returns saved, conflict, serialization failure, or save failure.
   */
  async save(tabId: TabId): Promise<RichSaveOutcome> {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined) return { kind: 'no-document' }
    if (runtime.conflict !== null) return { kind: 'conflict' }
    if (runtime.savePromise !== null) {
      const prior = await runtime.savePromise
      if (prior.kind === 'saved' && this.tabs.get(tabId) === runtime
        && (runtime.dirty || runtime.serializationFailure !== null)) return this.save(tabId)
      return prior
    }
    const promise = this.performSave(tabId, runtime)
    runtime.savePromise = promise
    try {
      return await promise
    } finally {
      runtime.savePromise = null
    }
  }

  /**
   * Observe live metadata version and classify own echo, external change, or conflict.
   * @param tabId - owning tab.
   * @param metaVersion - live metadata version from the file resource, when known.
   */
  observeMeta(tabId: TabId, metaVersion: string | undefined): void {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined || metaVersion === undefined) return
    if (metaVersion === runtime.justWrittenVersion || metaVersion === runtime.baseVersion) return
    if (runtime.saving) {
      runtime.pendingMetaVersion = metaVersion
      return
    }
    if (runtime.dirty || runtime.serializationFailure !== null || runtime.conflict !== null
      || runtime.draftRevision > runtime.savedRevision) {
      this.setConflict(runtime, tabId, metaVersion)
    }
  }

  /**
   * Allow this tab to open at the soft byte cap with an explicit override.
   * @param tabId - owning tab.
   */
  setSizeOverride(tabId: TabId): void {
    this.overrides.set(tabId, true)
    const runtime = this.tabs.get(tabId)
    if (runtime !== undefined) {
      runtime.sizeOverride = true
      this.patch(tabId, { sizeOverride: true })
      if (runtime.serializationSoftLimit !== null) this.flushSerialization(tabId)
      return
    }
    this.patch(tabId, { sizeOverride: true })
  }

  /**
   * Handle a synchronous close request.
   * @param tabId - tab requested to close.
   * @returns true when closing may proceed; false retains the tab and sets closeRequested.
   */
  requestClose(tabId: TabId): boolean {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined || !this.isBlocking(runtime)) return true
    runtime.closeRequested = true
    this.patch(tabId, { closeRequested: true })
    return false
  }

  /**
   * Clear a pending close request without discarding the draft.
   * @param tabId - owning tab.
   */
  cancelClose(tabId: TabId): void {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined) return
    runtime.closeRequested = false
    this.patch(tabId, { closeRequested: false })
  }

  /**
   * Save and close: succeeds only after the save commits cleanly with no conflict.
   * @param tabId - owning tab.
   * @returns true when the caller may close the tab.
   */
  async saveAndClose(tabId: TabId): Promise<boolean> {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined) return true
    const outcome = await this.save(tabId)
    if (this.tabs.get(tabId) !== runtime) return false
    if (outcome.kind !== 'saved' || this.isBlocking(runtime)) return false
    runtime.closeRequested = false
    this.patch(tabId, { closeRequested: false })
    return true
  }

  /**
   * Discard the draft and clear conflict/close state before closing or reloading.
   * @param tabId - owning tab.
   */
  discardDraft(tabId: TabId): void {
    const runtime = this.tabs.get(tabId)
    const epoch = (this.resetEpochs.get(tabId) ?? 0) + 1
    this.resetEpochs.set(tabId, epoch)
    if (runtime !== undefined) this.cleanupRuntime(tabId, runtime)
    this.tabs.delete(tabId)
    this.syncHold(tabId)
    this.patch(tabId, {
      ready: false,
      baseBytes: null,
      baseCanonical: '',
      baseVersion: '',
      baseAbsolutePath: '',
      draftBytes: null,
      draftCanonical: '',
      draftRevision: 0,
      serializedRevision: 0,
      savedRevision: 0,
      dirty: false,
      saving: false,
      serializing: false,
      serializationFailure: null,
      serializationSoftLimit: null,
      saveFailure: null,
      conflict: null,
      closeRequested: false,
      resetEpoch: epoch,
    })
  }

  /**
   * Reload the document through the owner after discarding the current draft.
   * @param tabId - owning tab.
   */
  reloadAndDiscard(tabId: TabId): void {
    this.discardDraft(tabId)
    this.bridgeOf(tabId)?.reloadDocument()
  }

  /**
   * Overwrite after explicit conflict confirmation using a fresh stat version.
   * @param tabId - owning tab.
   * @returns save outcome; a repeated conflict keeps the conflict banner.
   */
  async overwriteConflict(tabId: TabId): Promise<RichSaveOutcome> {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined) return { kind: 'no-document' }
    if (runtime.savePromise !== null) return runtime.savePromise
    const promise = this.runOverwrite(tabId, runtime)
    runtime.savePromise = promise
    try {
      return await promise
    } finally {
      runtime.savePromise = null
    }
  }

  /** Run the stat and save of one confirmed overwrite under the tab's single-flight promise. */
  private async runOverwrite(tabId: TabId, runtime: TabRuntime): Promise<RichSaveOutcome> {
    const stat = await this.deps.stat(runtime.target)
    if (!stat.ok) {
      const failure: RichSaveFailure = { code: stat.error.code, message: stat.error.message }
      runtime.saveFailure = failure
      this.patch(tabId, { saveFailure: failure })
      return { kind: 'failed', failure }
    }
    return this.performSave(tabId, runtime, stat.value.version, true)
  }

  /**
   * Text of the current draft for copying out of a failed or conflicting tab.
   * @param tabId - owning tab.
   * @returns decoded draft text, or an empty string when the tab has no draft.
   */
  draftText(tabId: TabId): string {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined) return ''
    this.flushSerialization(tabId)
    if (runtime.unverifiedBody !== null) {
      return `${runtime.document.frontmatter ?? ''}${runtime.unverifiedBody}`
    }
    return new TextDecoder().decode(runtime.draftBytes)
  }

  /**
   * Body Markdown of the current draft, used to seed a remounted editor.
   * @param tabId - owning tab.
   * @returns draft body text, or null when no draft is available.
   */
  draftBody(tabId: TabId): string | null {
    const runtime = this.tabs.get(tabId)
    if (runtime === undefined) return null
    if (runtime.unverifiedBody !== null) return runtime.unverifiedBody
    try {
      return decodeMarkdown(runtime.draftBytes).body
    } catch {
      return null
    }
  }

  /** Stop timers, abort in-flight saves, and release all runtime and bridge state. */
  dispose(): void {
    this.disposed = true
    for (const [tabId, runtime] of this.tabs) {
      this.cleanupRuntime(tabId, runtime)
      this.deps.actions.forget(tabId)
    }
    for (const retained of this.retained.values()) retained.signal.removeEventListener('abort', retained.listener)
    this.retained.clear()
    this.tabs.clear()
    this.bridges.clear()
    this.holds.clear()
    this.overrides.clear()
    this.resetEpochs.clear()
  }

  /**
   * Forget one tab's runtime and store bucket after its record ends.
   * @param tabId - ended tab.
   */
  forget(tabId: TabId): void {
    const retained = this.retained.get(tabId)
    if (retained !== undefined) {
      retained.signal.removeEventListener('abort', retained.listener)
      this.retained.delete(tabId)
    }
    const runtime = this.tabs.get(tabId)
    if (runtime !== undefined) this.cleanupRuntime(tabId, runtime)
    this.tabs.delete(tabId)
    this.bridges.delete(tabId)
    this.holds.delete(tabId)
    this.overrides.delete(tabId)
    this.resetEpochs.delete(tabId)
    this.deps.actions.forget(tabId)
  }

  private createRuntime(
    target: SessionFile,
    file: { readonly data: Uint8Array<ArrayBuffer>; readonly version: string; readonly absolutePath: string },
    document: DecodedMarkdown,
    baseCanonical: string,
    sizeOverride: boolean,
  ): TabRuntime {
    const baseBytes = ownBytes(file.data)
    return {
      target,
      document,
      baseBytes,
      baseCanonical,
      baseVersion: file.version,
      baseAbsolutePath: file.absolutePath,
      draftBytes: baseBytes,
      draftCanonical: baseCanonical,
      draftRevision: 0,
      serializedRevision: 0,
      savedRevision: 0,
      dirty: false,
      saving: false,
      serializationFailure: null,
      serializationSoftLimit: null,
      unverifiedBody: null,
      saveFailure: null,
      conflict: null,
      closeRequested: false,
      sizeOverride,
      timer: null,
      serializer: null,
      savePromise: null,
      saveAbort: null,
      saveAttempt: 0,
      justWrittenVersion: null,
      pendingMetaVersion: null,
      held: false,
    }
  }

  private async performSave(
    tabId: TabId,
    runtime: TabRuntime,
    expectedVersionOverride?: string,
    overwrite = false,
  ): Promise<RichSaveOutcome> {
    if (this.tabs.get(tabId) !== runtime) return { kind: 'no-document' }
    if (!this.flushSerialization(tabId)) {
      return { kind: 'serialization-failed', message: runtime.serializationFailure ?? 'serialization failed' }
    }
    if (runtime.conflict !== null && !overwrite) return { kind: 'conflict' }
    const snapshot = {
      revision: runtime.draftRevision,
      bytes: ownBytes(runtime.draftBytes),
      canonical: runtime.draftCanonical,
      expectedVersion: expectedVersionOverride ?? runtime.baseVersion,
    }
    const attempt = ++runtime.saveAttempt
    runtime.saving = true
    runtime.saveFailure = null
    this.patch(tabId, { saving: true, saveFailure: null })
    this.syncHold(tabId)
    const abort = new AbortController()
    runtime.saveAbort = abort
    let result: RemoteResult<{ absolutePath: string; version: string; bytes: number }>
    try {
      result = await this.deps.write(runtime.target, snapshot.bytes, snapshot.expectedVersion, abort.signal)
    } catch (error: unknown) {
      result = {
        ok: false,
        error: {
          code: 'workspace-file/write-failed',
          message: error instanceof Error ? error.message : String(error),
          details: {},
        } as never,
      }
    }
    if (this.disposed || this.tabs.get(tabId) !== runtime || runtime.saveAttempt !== attempt) {
      return { kind: 'no-document' }
    }
    runtime.saving = false
    runtime.saveAbort = null
    if (!result.ok) {
      const error = result.error
      if (error.code === 'workspace-file/conflict') {
        runtime.pendingMetaVersion = null
        runtime.saveFailure = null
        this.setConflict(runtime, tabId, null)
        return { kind: 'conflict' }
      }
      const limit = failureLimit(error.details)
      const failure: RichSaveFailure = {
        code: error.code,
        message: error.message,
        ...(limit === undefined ? {} : { limit }),
      }
      runtime.saveFailure = failure
      const pending = runtime.pendingMetaVersion
      runtime.pendingMetaVersion = null
      if (pending !== null && pending !== runtime.baseVersion) this.setConflict(runtime, tabId, pending)
      this.patch(tabId, { saving: false, saveFailure: failure })
      this.syncHold(tabId)
      return { kind: 'failed', failure }
    }
    const value = result.value
    runtime.justWrittenVersion = value.version
    runtime.baseBytes = snapshot.bytes
    runtime.baseCanonical = snapshot.canonical
    runtime.baseVersion = value.version
    runtime.baseAbsolutePath = value.absolutePath
    runtime.savedRevision = snapshot.revision
    if (runtime.draftRevision === snapshot.revision) {
      runtime.draftBytes = snapshot.bytes
      runtime.draftCanonical = snapshot.canonical
      runtime.dirty = false
    } else {
      runtime.dirty = runtime.draftRevision > runtime.savedRevision
    }
    runtime.saveFailure = null
    const pending = runtime.pendingMetaVersion
    runtime.pendingMetaVersion = null
    if (pending !== null && pending !== value.version) {
      runtime.conflict = { metaVersion: pending, baselineVersion: value.version }
    } else if (overwrite) {
      runtime.conflict = null
    }
    this.publish(runtime, tabId)
    this.bridgeOf(tabId)?.adoptBytes({
      data: snapshot.bytes,
      version: value.version,
      absolutePath: value.absolutePath,
      offset: 0,
      eof: true,
      bytes: snapshot.bytes.byteLength,
    })
    this.syncHold(tabId)
    return { kind: 'saved', version: value.version }
  }

  private setConflict(runtime: TabRuntime, tabId: TabId, metaVersion: string | null): void {
    const conflict: RichConflict = { metaVersion, baselineVersion: runtime.baseVersion }
    runtime.conflict = conflict
    this.patch(tabId, { conflict })
    this.syncHold(tabId)
  }

  private publish(runtime: TabRuntime, tabId: TabId): void {
    this.patch(tabId, {
      ready: true,
      baseBytes: runtime.baseBytes,
      baseCanonical: runtime.baseCanonical,
      baseVersion: runtime.baseVersion,
      baseAbsolutePath: runtime.baseAbsolutePath,
      draftBytes: runtime.draftBytes,
      draftCanonical: runtime.draftCanonical,
      draftRevision: runtime.draftRevision,
      serializedRevision: runtime.serializedRevision,
      savedRevision: runtime.savedRevision,
      dirty: runtime.dirty,
      saving: runtime.saving,
      serializationFailure: runtime.serializationFailure,
      serializationSoftLimit: runtime.serializationSoftLimit,
      saveFailure: runtime.saveFailure,
      conflict: runtime.conflict,
      closeRequested: runtime.closeRequested,
      sizeOverride: runtime.sizeOverride,
    })
  }

  private patch(tabId: TabId, patch: Partial<RichTabState>): void {
    this.deps.actions.update(tabId, patch)
  }

  private isBlocking(runtime: TabRuntime): boolean {
    return runtime.dirty || runtime.saving || runtime.serializationFailure !== null || runtime.conflict !== null
  }

  private scheduleSerialization(tabId: TabId, runtime: TabRuntime): void {
    this.clearTimer(runtime)
    runtime.timer = setTimeout(() => {
      runtime.timer = null
      this.flushSerialization(tabId)
    }, this.deps.debounceMs ?? DEFAULT_DEBOUNCE_MS)
  }

  private clearTimer(runtime: TabRuntime): void {
    if (runtime.timer !== null) {
      clearTimeout(runtime.timer)
      runtime.timer = null
    }
  }

  private syncHold(tabId: TabId, force = false): void {
    const runtime = this.tabs.get(tabId)
    const held = runtime !== undefined && this.isBlocking(runtime)
    const previous = this.holds.get(tabId) ?? false
    if (!force && held === previous) return
    this.holds.set(tabId, held)
    this.bridgeOf(tabId)?.setRefreshHeld(held)
  }

  private cleanupRuntime(tabId: TabId, runtime: TabRuntime): void {
    this.clearTimer(runtime)
    runtime.saveAttempt += 1
    runtime.saveAbort?.abort()
    runtime.saveAbort = null
    if (this.holds.get(tabId) === true) {
      this.holds.set(tabId, false)
      this.bridgeOf(tabId)?.setRefreshHeld(false)
    }
  }
}

/** Extract the numeric byte limit from a Remote failure's details without casting. */
function failureLimit(details: unknown): number | undefined {
  if (typeof details !== 'object' || details === null || !('limit' in details)) return undefined
  return typeof details.limit === 'number' ? details.limit : undefined
}

type RichTabState = import('./store.ts').RichTabState
