// @vitest-environment jsdom
/** Rich controller: debounced serialization, snapshot saves, conflicts, own echo, and close guards. */
import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceFileStat } from '@deepseek-ai/dsh-api-workspace-files/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { decodeMarkdown, ownBytes } from '../src/client/rich/codec.ts'
import { canonicalizeMarkdown } from '../src/client/rich/proof.ts'
import { RichController, type RichDocumentBridge, type RichSerializeResult, type RichSerializer } from '../src/client/rich/controller.ts'
import { createRichStore } from '../src/client/rich/store.ts'
import type { SessionFile, WriteWorkspaceFileBytes } from '../src/client/rpc.ts'

const SESSION = brandString<SessionId>('s')
const TAB_A = brandString<TabId>('tab-a')
const TAB_B = brandString<TabId>('tab-b')
const FILE: SessionFile = { sessionId: SESSION, path: 'notes.md' }
const LIMITS = { maxBytes: 600 * 1024, maxOverrideBytes: 1024 * 1024 }
const encoder = new TextEncoder()

function fileOf(text: string, version = 'v1') {
  return { data: encoder.encode(text), version, absolutePath: '/w/notes.md' }
}

function setup(options: { debounceMs?: number } = {}) {
  const instance = createRichStore().create()
  const write = vi.fn<WriteWorkspaceFileBytes>()
  const stat = vi.fn<(file: SessionFile, signal?: AbortSignal) => Promise<RemoteResult<WorkspaceFileStat>>>()
  const controller = new RichController({
    actions: instance.actions, write, stat, limits: LIMITS, debounceMs: options.debounceMs ?? 5,
  })
  const bridge: RichDocumentBridge = {
    adoptBytes: vi.fn(), setRefreshHeld: vi.fn(), reloadDocument: vi.fn(),
  }
  controller.attachBridge(TAB_A, bridge)
  return { instance, write, stat, controller, bridge }
}

function open(controller: RichController, tabId: TabId, text: string, version = 'v1', target: SessionFile = FILE) {
  const file = fileOf(text, version)
  const document = decodeMarkdown(file.data)
  const baseCanonical = canonicalizeMarkdown(document.body) ?? ''
  const result = controller.openDocument(tabId, target, file, document, baseCanonical)
  return { file, document, baseCanonical, result }
}

function ok(
  value: { absolutePath: string; version: string; bytes: number },
): RemoteResult<{ absolutePath: string; version: string; bytes: number }> {
  return { ok: true, value }
}

describe('rich controller opening and serialization', () => {
  it('opens with an exact baseline and returns the original bytes when serialization is unchanged', async () => {
    const h = setup()
    const opened = open(h.controller, TAB_A, '# Title\n\n* item\n')
    expect(opened.result).toBe('opened')
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ ready: true, baseVersion: 'v1', dirty: false, draftCanonical: opened.baseCanonical })
    expect(h.controller.flushSerialization(TAB_A)).toBe(true)
  })

  it('debounces edits, commits proven drafts, and saves snapshots with expectedVersion', async () => {
    vi.useFakeTimers()
    try {
      const h = setup({ debounceMs: 50 })
      open(h.controller, TAB_A, '# Title\n\n* item\n')
      const edited = { ok: true, bytes: ownBytes(encoder.encode('# Title\n\n* changed\n')), canonical: '# Title\n\n- changed' } satisfies RichSerializeResult
      const serialize = vi.fn(() => edited)
      h.controller.registerSerializer(TAB_A, { serialize } satisfies RichSerializer)
      h.controller.editStarted(TAB_A)
      expect(serialize).not.toHaveBeenCalled()
      expect(h.instance.getSnapshot().byTab[TAB_A]?.dirty).toBe(true)
      vi.advanceTimersByTime(50)
      expect(serialize).toHaveBeenCalledTimes(1)
      expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ dirty: true, serializationFailure: null, serializedRevision: 1 })
      h.write.mockResolvedValueOnce(ok({ absolutePath: '/w/notes.md', version: 'v2', bytes: edited.bytes.byteLength }))
      const outcome = await h.controller.save(TAB_A)
      expect(outcome).toEqual({ kind: 'saved', version: 'v2' })
      expect(h.write).toHaveBeenCalledWith(FILE, edited.bytes, 'v1', expect.any(AbortSignal))
      expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ baseVersion: 'v2', dirty: false, saving: false })
      const adopted = vi.mocked(h.bridge.adoptBytes).mock.lastCall?.[0]
      expect(adopted).toMatchObject({
        version: 'v2', absolutePath: '/w/notes.md', offset: 0, eof: true, bytes: edited.bytes.byteLength,
      })
      expect(adopted?.data).toBeInstanceOf(Blob)
      expect(h.bridge.setRefreshHeld).toHaveBeenLastCalledWith(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails closed when serialization fails and never calls the writer', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.registerSerializer(TAB_A, {
      serialize: () => ({ ok: false, message: 'proof-failed' }),
    })
    h.controller.editStarted(TAB_A)
    expect(await h.controller.save(TAB_A)).toEqual({ kind: 'serialization-failed', message: 'proof-failed' })
    expect(h.write).not.toHaveBeenCalled()
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ serializationFailure: 'proof-failed', dirty: true })
    expect(h.bridge.setRefreshHeld).toHaveBeenCalledWith(true)
  })

  it('reports missing serializer and thrown serializer failures', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.editStarted(TAB_A)
    expect(h.controller.flushSerialization(TAB_A)).toBe(false)
    expect(h.instance.getSnapshot().byTab[TAB_A]?.serializationFailure).toBe('serializer-unavailable')
    h.controller.registerSerializer(TAB_A, { serialize: () => { throw new Error('boom') } })
    h.controller.editStarted(TAB_A)
    expect(h.controller.flushSerialization(TAB_A)).toBe(false)
    expect(h.instance.getSnapshot().byTab[TAB_A]?.serializationFailure).toBe('boom')
  })
})

describe('rich controller save queue and conflicts', () => {
  it('keeps newer edits dirty when an older snapshot commits', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    const first = { ok: true as const, bytes: ownBytes(encoder.encode('one')), canonical: 'one' }
    const second = { ok: true as const, bytes: ownBytes(encoder.encode('two')), canonical: 'two' }
    let current = first
    h.controller.registerSerializer(TAB_A, { serialize: () => current })
    h.controller.editStarted(TAB_A)
    const pendingWrite = Promise.withResolvers<RemoteResult<{ absolutePath: string; version: string; bytes: number }>>()
    h.write.mockReturnValueOnce(pendingWrite.promise)
    const savePromise = h.controller.save(TAB_A)
    await vi.waitFor(() => { expect(h.write).toHaveBeenCalledTimes(1) })
    // Edit and serialize a newer revision while the first write is still in flight.
    current = second
    h.controller.editStarted(TAB_A)
    h.controller.flushSerialization(TAB_A)
    pendingWrite.resolve(ok({ absolutePath: '/w/notes.md', version: 'v2', bytes: 3 }))
    expect(await savePromise).toEqual({ kind: 'saved', version: 'v2' })
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ baseVersion: 'v2', dirty: true, savedRevision: 1, draftRevision: 2 })
    h.write.mockResolvedValueOnce(ok({ absolutePath: '/w/notes.md', version: 'v3', bytes: 3 }))
    expect(await h.controller.save(TAB_A)).toEqual({ kind: 'saved', version: 'v3' })
    expect(h.write).toHaveBeenLastCalledWith(FILE, second.bytes, 'v2', expect.any(AbortSignal))
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ dirty: false, baseVersion: 'v3' })
  })

  it('retains drafts on save failure and maps conflict, limit, and thrown write failures', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h.controller.editStarted(TAB_A)
    h.write.mockResolvedValueOnce({ ok: false, error: { code: 'workspace-file/too-large', message: 'too big', details: { path: 'notes.md', limit: 10 } } as never })
    expect(await h.controller.save(TAB_A)).toEqual({ kind: 'failed', failure: { code: 'workspace-file/too-large', message: 'too big', limit: 10 } })
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ dirty: true, saveFailure: { code: 'workspace-file/too-large', limit: 10 } })
    h.write.mockRejectedValueOnce(new Error('network'))
    expect(await h.controller.save(TAB_A)).toMatchObject({ kind: 'failed', failure: { code: 'workspace-file/write-failed', message: 'network' } })
  })

  it('enters conflict on stale writes and requires an explicit fresh-stat overwrite', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('draft')), canonical: 'draft' }) })
    h.controller.editStarted(TAB_A)
    h.write.mockResolvedValueOnce({ ok: false, error: { code: 'workspace-file/conflict', message: 'stale', details: { path: 'notes.md' } } as never })
    expect(await h.controller.save(TAB_A)).toEqual({ kind: 'conflict' })
    expect(h.instance.getSnapshot().byTab[TAB_A]?.conflict).toMatchObject({ baselineVersion: 'v1' })
    expect(await h.controller.save(TAB_A)).toEqual({ kind: 'conflict' })
    h.stat.mockResolvedValueOnce({ ok: false, error: { code: 'workspace-file/not-found', message: 'gone', details: { path: 'notes.md' } } as never })
    expect(await h.controller.overwriteConflict(TAB_A)).toMatchObject({ kind: 'failed', failure: { code: 'workspace-file/not-found' } })
    h.stat.mockResolvedValueOnce({ ok: true, value: { absolutePath: '/w/notes.md', version: 'v9' } })
    h.write.mockResolvedValueOnce(ok({ absolutePath: '/w/notes.md', version: 'v10', bytes: 5 }))
    expect(await h.controller.overwriteConflict(TAB_A)).toEqual({ kind: 'saved', version: 'v10' })
    expect(h.write).toHaveBeenLastCalledWith(FILE, expect.any(Uint8Array), 'v9', expect.any(AbortSignal))
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ baseVersion: 'v10', conflict: null, dirty: false })
  })

  it('classifies metadata notices: own echo ignored, clean reload allowed, dirty conflict', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.observeMeta(TAB_A, 'v2')
    expect(h.instance.getSnapshot().byTab[TAB_A]?.conflict).toBeNull()
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h.controller.editStarted(TAB_A)
    h.controller.observeMeta(TAB_A, 'v2')
    expect(h.instance.getSnapshot().byTab[TAB_A]?.conflict).toEqual({ metaVersion: 'v2', baselineVersion: 'v1' })
    // External notice arriving during a save is resolved against the write response version.
    const h2 = setup()
    open(h2.controller, TAB_A, '# Title\n')
    h2.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h2.controller.editStarted(TAB_A)
    const pending = Promise.withResolvers<RemoteResult<{ absolutePath: string; version: string; bytes: number }>>()
    h2.write.mockReturnValueOnce(pending.promise)
    const saving = h2.controller.save(TAB_A)
    await vi.waitFor(() => { expect(h2.write).toHaveBeenCalledTimes(1) })
    h2.controller.observeMeta(TAB_A, 'v2')
    expect(h2.instance.getSnapshot().byTab[TAB_A]?.conflict).toBeNull()
    pending.resolve(ok({ absolutePath: '/w/notes.md', version: 'v2', bytes: 1 }))
    expect(await saving).toEqual({ kind: 'saved', version: 'v2' })
    expect(h2.controller.draftText(TAB_A)).toBe('x')
    expect(h2.instance.getSnapshot().byTab[TAB_A]?.conflict).toBeNull()
  })

  it('two tabs of one file: the later writer conflicts instead of overwriting', async () => {
    const instance = createRichStore().create()
    let diskVersion = 'v1'
    const write: WriteWorkspaceFileBytes = async (_file, bytes, expectedVersion) => {
      if (expectedVersion !== diskVersion) {
        return { ok: false, error: { code: 'workspace-file/conflict', message: 'stale', details: { path: 'notes.md' } } as never }
      }
      diskVersion = diskVersion === 'v1' ? 'v2' : `${diskVersion}+`
      return ok({ absolutePath: '/w/notes.md', version: diskVersion, bytes: bytes.byteLength })
    }
    const controller = new RichController({
      actions: instance.actions, write: vi.fn(write), stat: vi.fn(), limits: LIMITS, debounceMs: 1,
    })
    open(controller, TAB_A, '# Title\n')
    open(controller, TAB_B, '# Title\n')
    controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('a')), canonical: 'a' }) })
    controller.registerSerializer(TAB_B, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('b')), canonical: 'b' }) })
    controller.editStarted(TAB_A)
    controller.editStarted(TAB_B)
    expect(await controller.save(TAB_A)).toEqual({ kind: 'saved', version: 'v2' })
    expect(await controller.save(TAB_B)).toEqual({ kind: 'conflict' })
    expect(instance.getSnapshot().byTab[TAB_B]?.conflict).toEqual({ metaVersion: null, baselineVersion: 'v1' })
  })
})

describe('rich controller edge paths', () => {
  it('handles missing runtimes, bridge cleanup, aborted retain, and override reuse', async () => {
    const h = setup()
    expect(h.controller.flushSerialization(TAB_B)).toBe(false)
    h.controller.editStarted(TAB_B)
    const disposeMissing = h.controller.registerSerializer(TAB_B, { serialize: () => ({ ok: true, bytes: new Uint8Array(), canonical: '' }) })
    disposeMissing()
    h.controller.cancelClose(TAB_B)
    h.controller.setSizeOverride(TAB_B)
    expect(h.instance.getSnapshot().byTab[TAB_B]?.sizeOverride).toBe(true)
    expect(h.instance.getSnapshot().byTab[TAB_B]?.ready).toBe(false)
    expect(h.controller.draftBody(TAB_B)).toBeNull()
    expect(await h.controller.saveAndClose(TAB_B)).toBe(true)
    expect(await h.controller.overwriteConflict(TAB_B)).toEqual({ kind: 'no-document' })
    const aborted = new AbortController()
    aborted.abort()
    h.controller.retain(TAB_A, aborted.signal)
    expect(h.instance.getSnapshot().byTab[TAB_A]).toBeUndefined()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.setSizeOverride(TAB_A)
    expect(h.instance.getSnapshot().byTab[TAB_A]?.sizeOverride).toBe(true)
    // Clean version change keeps the tab's override.
    expect(open(h.controller, TAB_A, '# Next\n', 'v2').result).toBe('opened')
    expect(h.instance.getSnapshot().byTab[TAB_A]?.sizeOverride).toBe(true)
    // Double bridge cleanup and cleanup after forgetting are harmless.
    const bridge = { adoptBytes: vi.fn(), setRefreshHeld: vi.fn(), reloadDocument: vi.fn() }
    const detach = h.controller.attachBridge(TAB_A, bridge)
    detach()
    detach()
    h.controller.forget(TAB_A)
    detach()
  })

  it('covers serializer revision changes, mid-serialization conflict, and tab removal during saves', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    const controller = h.controller
    controller.registerSerializer(TAB_A, {
      serialize: () => {
        controller.editStarted(TAB_A)
        return { ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }
      },
    })
    controller.editStarted(TAB_A)
    expect(controller.flushSerialization(TAB_A)).toBe(false)
    expect(await controller.save(TAB_A)).toEqual({ kind: 'serialization-failed', message: 'serialization failed' })
    controller.dispose()
    const h2 = setup()
    open(h2.controller, TAB_A, '# Title\n')
    h2.controller.registerSerializer(TAB_A, {
      serialize: () => {
        h2.controller.observeMeta(TAB_A, 'v9')
        return { ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }
      },
    })
    h2.controller.editStarted(TAB_A)
    expect(await h2.controller.save(TAB_A)).toEqual({ kind: 'conflict' })
    expect(h2.write).not.toHaveBeenCalled()
    const h3 = setup()
    open(h3.controller, TAB_A, '# Title\n')
    h3.controller.registerSerializer(TAB_A, {
      serialize: () => {
        h3.controller.forget(TAB_A)
        return { ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }
      },
    })
    h3.controller.editStarted(TAB_A)
    expect(await h3.controller.save(TAB_A)).toEqual({ kind: 'no-document' })
  })

  it('handles concurrent save calls, discard-during-save, dispose-during-save, and pending metadata on failures', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h.controller.editStarted(TAB_A)
    const pending = Promise.withResolvers<RemoteResult<{ absolutePath: string; version: string; bytes: number }>>()
    h.write.mockReturnValueOnce(pending.promise)
    const first = h.controller.save(TAB_A)
    const second = h.controller.save(TAB_A)
    const overwrite = h.controller.overwriteConflict(TAB_A)
    pending.resolve(ok({ absolutePath: '/w/notes.md', version: 'v2', bytes: 1 }))
    expect(await first).toEqual({ kind: 'saved', version: 'v2' })
    expect(await second).toEqual({ kind: 'saved', version: 'v2' })
    expect(await overwrite).toEqual({ kind: 'saved', version: 'v2' })
    // Concurrent save while a newer revision is dirty saves that revision after the first commits.
    const h2 = setup()
    open(h2.controller, TAB_A, '# Title\n')
    let calls = 0
    h2.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode(`x${++calls}`)), canonical: `x${calls}` }) })
    h2.controller.editStarted(TAB_A)
    const firstPending = Promise.withResolvers<RemoteResult<{ absolutePath: string; version: string; bytes: number }>>()
    h2.write.mockReturnValueOnce(firstPending.promise)
    const saving = h2.controller.save(TAB_A)
    const waiting = h2.controller.save(TAB_A)
    await vi.waitFor(() => { expect(h2.write).toHaveBeenCalledTimes(1) })
    h2.controller.editStarted(TAB_A)
    h2.write.mockResolvedValueOnce(ok({ absolutePath: '/w/notes.md', version: 'v3', bytes: 2 }))
    firstPending.resolve(ok({ absolutePath: '/w/notes.md', version: 'v2', bytes: 2 }))
    expect(await saving).toEqual({ kind: 'saved', version: 'v2' })
    expect(await waiting).toEqual({ kind: 'saved', version: 'v3' })
    // Discard while a save is in flight: the response is ignored and save-and-close returns false.
    const h3 = setup()
    open(h3.controller, TAB_A, '# Title\n')
    h3.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h3.controller.editStarted(TAB_A)
    const late = Promise.withResolvers<RemoteResult<{ absolutePath: string; version: string; bytes: number }>>()
    h3.write.mockReturnValueOnce(late.promise)
    const closeSave = h3.controller.saveAndClose(TAB_A)
    await vi.waitFor(() => { expect(h3.write).toHaveBeenCalledTimes(1) })
    h3.controller.discardDraft(TAB_A)
    late.resolve(ok({ absolutePath: '/w/notes.md', version: 'v2', bytes: 1 }))
    expect(await closeSave).toBe(false)
    // Dispose while a save is in flight ignores the response.
    const h4 = setup()
    open(h4.controller, TAB_A, '# Title\n')
    h4.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h4.controller.editStarted(TAB_A)
    const disposedWrite = Promise.withResolvers<RemoteResult<{ absolutePath: string; version: string; bytes: number }>>()
    h4.write.mockReturnValueOnce(disposedWrite.promise)
    const disposedSave = h4.controller.save(TAB_A)
    await vi.waitFor(() => { expect(h4.write).toHaveBeenCalledTimes(1) })
    h4.controller.dispose()
    disposedWrite.resolve(ok({ absolutePath: '/w/notes.md', version: 'v2', bytes: 1 }))
    expect(await disposedSave).toEqual({ kind: 'no-document' })
  })

  it('conflicts when metadata changes during a failed or successful save, and handles draftBody decode failure', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h.controller.editStarted(TAB_A)
    const pending = Promise.withResolvers<RemoteResult<{ absolutePath: string; version: string; bytes: number }>>()
    h.write.mockReturnValueOnce(pending.promise)
    const saving = h.controller.save(TAB_A)
    await vi.waitFor(() => { expect(h.write).toHaveBeenCalledTimes(1) })
    h.controller.observeMeta(TAB_A, 'v4')
    pending.resolve({ ok: false, error: { code: 'workspace-file/write-failed', message: 'io', details: {} } as never })
    expect(await saving).toMatchObject({ kind: 'failed' })
    expect(h.instance.getSnapshot().byTab[TAB_A]?.conflict).toMatchObject({ metaVersion: 'v4' })
    const h2 = setup()
    open(h2.controller, TAB_A, '# Title\n')
    h2.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h2.controller.editStarted(TAB_A)
    const pending2 = Promise.withResolvers<RemoteResult<{ absolutePath: string; version: string; bytes: number }>>()
    h2.write.mockReturnValueOnce(pending2.promise)
    const saving2 = h2.controller.save(TAB_A)
    await vi.waitFor(() => { expect(h2.write).toHaveBeenCalledTimes(1) })
    h2.controller.observeMeta(TAB_A, 'v5')
    pending2.resolve(ok({ absolutePath: '/w/notes.md', version: 'v2', bytes: 1 }))
    expect(await saving2).toEqual({ kind: 'saved', version: 'v2' })
    expect(h2.instance.getSnapshot().byTab[TAB_A]?.conflict).toMatchObject({ metaVersion: 'v5', baselineVersion: 'v2' })
    const invalid = setup()
    open(invalid.controller, TAB_A, '# Title\n')
    invalid.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(new Uint8Array([0xff])), canonical: 'x' }) })
    invalid.controller.editStarted(TAB_A)
    invalid.controller.flushSerialization(TAB_A)
    expect(invalid.controller.draftBody(TAB_A)).toBeNull()
  })
})

describe('rich controller defensive branches', () => {
  it('handles non-Error failures, malformed limits, duplicate serializers, and bridge stacks', async () => {
    const h = setup()
    h.controller.discardDraft(TAB_B)
    open(h.controller, TAB_A, '# Title\n')
    const firstSerializer: RichSerializer = { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('one')), canonical: 'one' }) }
    const disposeFirstSerializer = h.controller.registerSerializer(TAB_A, firstSerializer)
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('two')), canonical: 'two' }) })
    disposeFirstSerializer()
    h.controller.editStarted(TAB_A)
    expect(h.controller.flushSerialization(TAB_A)).toBe(true)
    h.controller.registerSerializer(TAB_A, { serialize: () => { throw 'bang' } })
    h.controller.editStarted(TAB_A)
    expect(h.controller.flushSerialization(TAB_A)).toBe(false)
    expect(h.instance.getSnapshot().byTab[TAB_A]?.serializationFailure).toBe('bang')
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h.controller.editStarted(TAB_A)
    h.write.mockRejectedValueOnce('down')
    const thrown = await h.controller.save(TAB_A)
    expect(thrown).toMatchObject({ kind: 'failed', failure: { code: 'workspace-file/write-failed', message: 'down' } })
    h.controller.editStarted(TAB_A)
    h.write.mockResolvedValueOnce({
      ok: false,
      error: { code: 'workspace-file/too-large', message: 'big', details: { path: 'notes.md', limit: '10' } } as never,
    })
    const malformed = await h.controller.save(TAB_A)
    expect(malformed).toMatchObject({ kind: 'failed', failure: { code: 'workspace-file/too-large', message: 'big' } })
    expect(malformed.kind === 'failed' ? malformed.failure.limit : 'set').toBeUndefined()
    const otherBridge: RichDocumentBridge = { adoptBytes: vi.fn(), setRefreshHeld: vi.fn(), reloadDocument: vi.fn() }
    const detachFirst = h.controller.attachBridge(TAB_A, otherBridge)
    const detachSecond = h.controller.attachBridge(TAB_A, otherBridge)
    detachFirst()
    detachFirst()
    detachSecond()
    h.controller.dispose()
  })
})

describe('rich controller recovery, single-flight, and retention', () => {
  it('retains unverified draft text for copy and remount after serialization failures', () => {
    const h = setup()
    open(h.controller, TAB_A, '---\ntitle: x\n---\nbody\n')
    let blocked = true
    h.controller.registerSerializer(TAB_A, {
      serialize: () => blocked
        ? { ok: false, message: 'blocked', draftBody: 'edited body' }
        : { ok: true, bytes: ownBytes(encoder.encode('---\ntitle: x\n---\nverified\n')), canonical: 'verified' },
    })
    h.controller.editStarted(TAB_A)
    expect(h.controller.flushSerialization(TAB_A)).toBe(false)
    expect(h.controller.draftBody(TAB_A)).toBe('edited body')
    expect(h.controller.draftText(TAB_A)).toContain('---\ntitle: x\n---\nedited body')
    // A conflict raised before debounce flushes still copies the latest editor revision.
    blocked = false
    h.controller.editStarted(TAB_A)
    expect(h.controller.draftText(TAB_A)).toContain('---\ntitle: x\n---\nverified')
    expect(h.controller.draftBody(TAB_A)).toBe('verified\n')
    expect(h.instance.getSnapshot().byTab[TAB_A]?.serializationFailure).toBeNull()
    const plain = setup()
    open(plain.controller, TAB_A, 'body\n')
    plain.controller.registerSerializer(TAB_A, {
      serialize: () => ({ ok: false, message: 'blocked', draftBody: 'plain draft' }),
    })
    plain.controller.editStarted(TAB_A)
    expect(plain.controller.draftText(TAB_A)).toBe('plain draft')
  })

  it('retries a soft-size save refusal after the tab override', () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    let soft = true
    h.controller.registerSerializer(TAB_A, {
      serialize: () => soft
        ? { ok: false, message: 'soft', softLimit: 10, draftBody: 'draft' }
        : { ok: true, bytes: ownBytes(encoder.encode('draft')), canonical: 'draft' },
    })
    h.controller.editStarted(TAB_A)
    expect(h.controller.flushSerialization(TAB_A)).toBe(false)
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ serializationSoftLimit: 10, serializationFailure: 'soft' })
    soft = false
    h.controller.setSizeOverride(TAB_A)
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({
      sizeOverride: true, serializationFailure: null, serializationSoftLimit: null,
    })
    expect(h.instance.getSnapshot().byTab[TAB_A]?.dirty).toBe(true)
  })

  it('keeps overwriteConflict single-flight across stat and cancels on discard', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h.controller.editStarted(TAB_A)
    h.write.mockResolvedValueOnce({ ok: false, error: { code: 'workspace-file/conflict', message: 'stale', details: { path: 'notes.md' } } as never })
    await h.controller.save(TAB_A)
    const stat = Promise.withResolvers<RemoteResult<WorkspaceFileStat>>()
    h.stat.mockReturnValueOnce(stat.promise)
    h.write.mockResolvedValueOnce(ok({ absolutePath: '/w/notes.md', version: 'v10', bytes: 1 }))
    const first = h.controller.overwriteConflict(TAB_A)
    const second = h.controller.overwriteConflict(TAB_A)
    expect(h.stat).toHaveBeenCalledTimes(1)
    stat.resolve({ ok: true, value: { absolutePath: '/w/notes.md', version: 'v9' } })
    expect(await first).toEqual({ kind: 'saved', version: 'v10' })
    expect(await second).toEqual({ kind: 'saved', version: 'v10' })
    expect(h.write).toHaveBeenCalledTimes(2)
    const h2 = setup()
    open(h2.controller, TAB_A, '# Title\n')
    h2.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h2.controller.editStarted(TAB_A)
    h2.write.mockResolvedValueOnce({ ok: false, error: { code: 'workspace-file/conflict', message: 'stale', details: { path: 'notes.md' } } as never })
    await h2.controller.save(TAB_A)
    const pendingStat = Promise.withResolvers<RemoteResult<WorkspaceFileStat>>()
    h2.stat.mockReturnValueOnce(pendingStat.promise)
    const pendingOverwrite = h2.controller.overwriteConflict(TAB_A)
    h2.controller.discardDraft(TAB_A)
    pendingStat.resolve({ ok: true, value: { absolutePath: '/w/notes.md', version: 'v9' } })
    expect(await pendingOverwrite).toEqual({ kind: 'no-document' })
    expect(h2.write).toHaveBeenCalledTimes(1)
  })

  it('dedupes retention listeners and releases them on abort and disposal', () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    const forget = vi.spyOn(h.instance.actions, 'forget')
    const abort = new AbortController()
    h.controller.retain(TAB_A, abort.signal)
    h.controller.retain(TAB_A, abort.signal)
    abort.abort()
    expect(forget).toHaveBeenCalledTimes(1)
    open(h.controller, TAB_A, '# Title\n')
    const abortAfterDispose = new AbortController()
    h.controller.retain(TAB_A, abortAfterDispose.signal)
    h.controller.dispose()
    const beforeAbort = forget.mock.calls.length
    abortAfterDispose.abort()
    expect(forget).toHaveBeenCalledTimes(beforeAbort)
  })
})

describe('rich controller close protection and reload', () => {
  it('blocks closing a dirty tab until saved, discarded, or cancelled', async () => {
    const h = setup()
    expect(h.controller.requestClose(TAB_A)).toBe(true)
    open(h.controller, TAB_A, '# Title\n')
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }) })
    h.controller.editStarted(TAB_A)
    expect(h.controller.requestClose(TAB_A)).toBe(false)
    expect(h.instance.getSnapshot().byTab[TAB_A]?.closeRequested).toBe(true)
    h.controller.cancelClose(TAB_A)
    expect(h.instance.getSnapshot().byTab[TAB_A]?.closeRequested).toBe(false)
    h.controller.requestClose(TAB_A)
    h.write.mockResolvedValueOnce(ok({ absolutePath: '/w/notes.md', version: 'v2', bytes: 1 }))
    expect(await h.controller.saveAndClose(TAB_A)).toBe(true)
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ closeRequested: false, dirty: false })
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: false, message: 'fail' }) })
    h.controller.editStarted(TAB_A)
    expect(await h.controller.saveAndClose(TAB_A)).toBe(false)
    h.controller.discardDraft(TAB_A)
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({
      dirty: false, conflict: null, serializationFailure: null, closeRequested: false,
    })
  })

  it('reloads after discard, reuses same-version drafts on remount, and conflicts on changed versions while dirty', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.registerSerializer(TAB_A, { serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('# Edited\n')), canonical: '# Edited' }) })
    h.controller.editStarted(TAB_A)
    h.controller.flushSerialization(TAB_A)
    expect(h.controller.draftBody(TAB_A)).toBe('# Edited\n')
    expect(open(h.controller, TAB_A, '# Title\n').result).toBe('restored')
    expect(open(h.controller, TAB_A, '# Changed\n', 'v2').result).toBe('conflict')
    h.controller.reloadAndDiscard(TAB_A)
    expect(h.bridge.reloadDocument).toHaveBeenCalledTimes(1)
    expect(open(h.controller, TAB_A, '# Changed\n', 'v2').result).toBe('opened')
    expect(h.instance.getSnapshot().byTab[TAB_A]).toMatchObject({ baseVersion: 'v2', dirty: false })
    expect(h.controller.draftText(TAB_B)).toBe('')
    expect(await h.controller.save(TAB_B)).toEqual({ kind: 'no-document' })
  })

  it('forgets a retained tab on abort and disposes all controllers', async () => {
    const h = setup()
    open(h.controller, TAB_A, '# Title\n')
    const abort = new AbortController()
    h.controller.retain(TAB_A, abort.signal)
    abort.abort()
    expect(h.instance.getSnapshot().byTab[TAB_A]).toBeUndefined()
    open(h.controller, TAB_A, '# Title\n')
    h.controller.dispose()
    expect(h.instance.getSnapshot().byTab[TAB_A]).toBeUndefined()
    expect(await h.controller.save(TAB_A)).toEqual({ kind: 'no-document' })
  })
})

it('reads live Rich limits on every serialized revision', () => {
  let limits = { maxBytes: 1000, maxOverrideBytes: 2000 }
  const instance = createRichStore().create()
  const controller = new RichController({
    actions: instance.actions, write: vi.fn(), stat: vi.fn(), limits: () => limits, debounceMs: 1000,
  })
  const opened = open(controller, TAB_A, '# Title\n\nbody\n')
  const bytes = ownBytes(encoder.encode('# Title\n\nchanged\n'))
  const serialize = vi.fn((_input: { limits: { maxBytes: number; maxOverrideBytes: number } }) => ({
    ok: true as const, bytes, canonical: opened.baseCanonical,
  }))
  controller.attachBridge(TAB_A, { adoptBytes: vi.fn(), setRefreshHeld: vi.fn(), reloadDocument: vi.fn() })
  controller.registerSerializer(TAB_A, { serialize } satisfies RichSerializer)
  controller.editStarted(TAB_A)
  expect(controller.flushSerialization(TAB_A)).toBe(true)
  expect(serialize.mock.calls[0]?.[0].limits).toEqual(limits)
  limits = { maxBytes: 300, maxOverrideBytes: 400 }
  controller.editStarted(TAB_A)
  expect(controller.flushSerialization(TAB_A)).toBe(true)
  expect(serialize.mock.calls[1]?.[0].limits).toEqual(limits)
})
