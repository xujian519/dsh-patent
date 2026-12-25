import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  approvalCaseId,
  canonicalJson,
  recomputeDrawingArtifactDigest,
  serializeCadReviewThread,
  type AnchorId,
  type ApprovalReceiptVerifier,
  type CadReviewThread,
  type CaseId,
  type ComponentId,
  type DrawingArtifact,
  type FigureId,
  type Geometry,
  type PdirGeometry,
  type SourceContentRef,
  type ViewId,
} from '@deepseek-ai/dsh-patent-core'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { createManagedCadSourceImport, createPatentCadSourceFacade, importCadSource } from '../src/figure/cad-source-service.ts'
import type { PatentCadSourceProvider } from '../src/figure/cad-source-service.ts'
import { projectCadReviewThreads } from '../src/figure/cad-review-projection.ts'
import { appendAgentNote, closeReviewThread, relocateThreadsForSource } from '../src/figure/cad-review-thread-service.ts'
import {
  loadCadReviewThread,
  loadScopedCadReviewThread,
  saveCadReviewThread,
  saveScopedCadReviewThread,
  verifyCadReviewThreadAttachments,
} from '../src/figure/cad-review-thread-store.ts'
import {
  buildCadSourceImpactReport,
  createLegacyCadSourceImpactReader,
  generateCadSourceImpactReport,
  type CadSourceImpactChange,
  type CadSourceImpactCurrentArtifact,
  type CadSourceImpactReader,
} from '../src/figure/cad-source-impact.ts'
import { buildPdirFigureArtifact, specificationSourceRef } from '../src/figure/pdir/artifact-build.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'

type ReaddirEntry = { readonly name: string; readonly isFile: () => boolean }

const mockState = vi.hoisted(() => ({
  assertThread: null as null | ((value: unknown) => void),
  serializeThread: null as null | ((thread: CadReviewThread) => string),
  parseThread: null as null | ((source: string) => CadReviewThread),
  parseArtifact: null as null | ((text: string) => DrawingArtifact),
  getArtifactFailure: null as null | (() => unknown),
  readdirFailure: null as null | (() => unknown),
  readdirEntries: null as null | readonly ReaddirEntry[],
}))

vi.mock('@deepseek-ai/dsh-patent-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-patent-core')>()
  const assertThread: (value: unknown) => void = actual.assertCadReviewThread
  return {
    ...actual,
    assertCadReviewThread: (value: unknown): void => {
      if (mockState.assertThread !== null) {
        mockState.assertThread(value)
        return
      }
      assertThread(value)
    },
    serializeCadReviewThread: (thread: CadReviewThread): string => {
      if (mockState.serializeThread !== null) return mockState.serializeThread(thread)
      return actual.serializeCadReviewThread(thread)
    },
    parseCadReviewThreadJson: (source: string): CadReviewThread => {
      if (mockState.parseThread !== null) return mockState.parseThread(source)
      return actual.parseCadReviewThreadJson(source)
    },
    parseDrawingArtifactJson: (text: string): DrawingArtifact => {
      if (mockState.parseArtifact !== null) return mockState.parseArtifact(text)
      return actual.parseDrawingArtifactJson(text)
    },
  }
})

vi.mock('@deepseek-ai/dsh-patent-workflow/artifacts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-patent-workflow/artifacts')>()
  return {
    ...actual,
    getArtifact: async (caseDir: string, ref: string) => {
      if (mockState.getArtifactFailure !== null) throw mockState.getArtifactFailure()
      return actual.getArtifact(caseDir, ref)
    },
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      if (mockState.readdirFailure !== null) throw mockState.readdirFailure()
      if (mockState.readdirEntries !== null) return mockState.readdirEntries
      return await actual.readdir(...args)
    }) as typeof actual.readdir,
  }
})

const tempDirs: string[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  mockState.assertThread = null
  mockState.serializeThread = null
  mockState.parseThread = null
  mockState.parseArtifact = null
  mockState.getArtifactFailure = null
  mockState.readdirFailure = null
  mockState.readdirEntries = null
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function capturedError(fn: () => unknown): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error('expected function to throw')
}

async function rejectedError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error: unknown) {
    return error
  }
  throw new Error('expected promise to reject')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function expectRejectedWith(promise: Promise<unknown>, code: string, message?: string): Promise<void> {
  const error = await rejectedError(promise)
  expect(error).toMatchObject({ code })
  if (message !== undefined) expect(errorMessage(error)).toContain(message)
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** provider facade regressions. */
describe('CAD source service coverage edges', () => {
  const PROVIDER: PatentCadSourceProvider = {
    providerId: 'cad-studio',
    kind: 'cad-studio',
    adapterVersion: '1.0.0',
    capabilities: ['resolve-objects'],
    resolveObjects: async () => ({ status: 'resolved', anchors: [] }),
  }
  const BUNDLE: SourceContentRef = {
    ref: `cad_source_bundle@${'a'.repeat(64)}`,
    sha256: 'a'.repeat(64),
    mediaType: 'application/json',
  }

  it('rejects empty and mutated provider registrations and unsupported resolution', async () => {
    const facade = createPatentCadSourceFacade()
    expect(() => facade.registerProvider({ ...PROVIDER, providerId: '   ' })).toThrow(/cannot be empty|不能为空/u)

    const mutable: PatentCadSourceProvider = { ...PROVIDER }
    const dispose = facade.registerProvider(mutable)
    Reflect.set(mutable, 'providerId', 'renamed-after-registration')
    dispose()
    expect(facade.listProviders()).toHaveLength(1)
    dispose()

    const emptyCapabilities = createPatentCadSourceFacade()
    const disposeNoCapability = emptyCapabilities.registerProvider({ ...PROVIDER, providerId: 'no-cap', capabilities: [] })
    await expectRejectedWith(
      emptyCapabilities.resolveObjects('no-cap', { bundle: BUNDLE, cadObject: 'obj', rules: [] }),
      'setup_required',
    )
    disposeNoCapability()

    const noResolver = createPatentCadSourceFacade()
    const { resolveObjects: _omit, ...withoutResolver } = PROVIDER
    const disposeNoResolver = noResolver.registerProvider({ ...withoutResolver, providerId: 'no-resolver' })
    await expect(noResolver.resolveObjects('no-resolver', { bundle: BUNDLE, cadObject: 'obj', rules: [] }))
      .rejects.toMatchObject({ code: 'setup_required' })
    disposeNoResolver()
  })

  it('persists optional geometry identity and validates managed bundle receipts', async () => {
    const legacyPort = {
      putBytes: async (bytes: Uint8Array) => ({ ref: `bytes:${String(bytes.length)}`, sha256: 'b'.repeat(64) }),
      putBundle: async (text: string) => ({ ref: `bundle:${String(text.length)}`, sha256: 'c'.repeat(64) }),
    }
    const result = await importCadSource({
      scope: { scopeType: 'case', caseId: 'case-impact' },
      provider: { providerId: 'manual-import', adapterVersion: 'v1' },
      sourceFiles: [],
      exportFiles: [{ bytes: new TextEncoder().encode('STEP'), format: 'STEP', options: {} }],
      limitations: ['fixture limitation'],
      geometryIdentity: { algorithm: 'volume', value: '42' },
    }, legacyPort)
    expect(result.bundle.ref).toMatch(/^bundle:/u)

    const emptyCommit = vi.fn(async () => ({
      status: 'recorded' as const,
      candidateId: 'candidate-1' as never,
      candidateRecordId: `sha256:${'f'.repeat(64)}` as never,
      artifactRefs: [],
    }))
    const managedEmpty = createManagedCadSourceImport({
      putObject: async () => { throw new Error('unused') },
      readObject: async () => { throw new Error('unused') },
      registerCandidate: emptyCommit,
    })
    await managedEmpty.registerCandidate()
    expect(emptyCommit).not.toHaveBeenCalled()

    const bundleText = '{"schemaVersion":1}'
    const digest = sha256Text(bundleText)
    const badDigest = createManagedCadSourceImport({
      putObject: async () => ({ digest: `sha256:${'0'.repeat(64)}` as never, byteLength: new TextEncoder().encode(bundleText).byteLength }),
      readObject: async () => { throw new Error('unused') },
      registerCandidate: async () => { throw new Error('unused') },
    })
    await expect(badDigest.port.putBundle(bundleText)).rejects.toMatchObject({ code: 'tool_execution_failed' })
    const badLength = createManagedCadSourceImport({
      putObject: async () => ({ digest: `sha256:${digest}` as never, byteLength: 1 }),
      readObject: async () => { throw new Error('unused') },
      registerCandidate: async () => { throw new Error('unused') },
    })
    await expect(badLength.port.putBundle(bundleText)).rejects.toMatchObject({ code: 'tool_execution_failed' })
  })
})

/** projection branch coverage. */
describe('CAD review projection coverage edges', () => {
  const VIEW_A = 'view:A' as ViewId
  const element: Geometry = {
    id: 'element-c',
    owner: { kind: 'component', id: 'cmp-c' as ComponentId },
    viewId: VIEW_A,
    role: 'outline',
    shape: { kind: 'circle', center: { xMm: 5, yMm: 5 }, radiusMm: 2 },
    appearance: { stylePointer: 'outline' },
  }
  const { viewId: _omittedView, ...elementWithoutView } = element
  const geometry: PdirGeometry = {
    version: 2,
    figureId: 'fig-1' as never,
    widthMm: 100,
    heightMm: 80,
    elements: [element],
    anchors: [
      {
        id: 'anchor:a' as AnchorId,
        viewId: VIEW_A,
        componentId: 'cmp-a' as ComponentId,
        point: { xMm: 10, yMm: 20 },
        visibility: 'visible',
        source: 'explicit',
      },
    ],
  }

  it('ignores elements without a view and reports missing anchors without a view mapping', () => {
    const noView: PdirGeometry = { ...geometry, elements: [elementWithoutView], anchors: [] }
    const unlocated = projectCadReviewThreads({
      pdir: noView,
      opinions: [{ threadId: 't-no-view', componentId: 'cmp-c', ruleId: 'rule' }],
    })
    expect(unlocated[0]).toMatchObject({ views: [], unlocatedReason: 'component-anchor-missing' })

    const withViewButUnmapped = projectCadReviewThreads({
      pdir: { ...geometry, anchors: [] },
      opinions: [{ threadId: 't-unmapped', componentId: 'cmp-c', ruleId: 'rule' }],
    })
    expect(withViewButUnmapped[0]?.views).toEqual([expect.objectContaining({
      viewId: VIEW_A,
      coordinateSpace: 'unlocalized',
      canvasConversion: 'unavailable',
      visibility: 'not_assessed',
    })])
    expect(withViewButUnmapped[0]?.views[0]).not.toHaveProperty('viewName')
  })

  it('reports ambiguous anchors with view names as unavailable', () => {
    const multi: PdirGeometry = {
      ...geometry,
      anchors: [
        { ...geometry.anchors[0]!, id: 'anchor:a0' as AnchorId },
        { ...geometry.anchors[0]!, id: 'anchor:a1' as AnchorId, point: { xMm: 30, yMm: 40 } },
      ],
    }
    const result = projectCadReviewThreads({
      pdir: multi,
      opinions: [{ threadId: 't-multi', componentId: 'cmp-a', ruleId: 'rule' }],
      views: [{ viewId: VIEW_A, viewName: 'front' }],
    })
    expect(result[0]?.views[0]).toMatchObject({
      viewId: VIEW_A,
      viewName: 'front',
      coordinateSpace: 'unlocalized',
      canvasConversion: 'unavailable',
    })
  })

  it('rejects visibility evidence whose anchor id is not in the component view', () => {
    const noViews = projectCadReviewThreads({
      pdir: geometry,
      opinions: [{ threadId: 't-a', componentId: 'cmp-a', ruleId: 'rule' }],
      visibility: [{
        threadId: 't-a',
        componentId: 'cmp-a',
        ruleId: 'rule',
        viewId: VIEW_A,
        visibility: 'visible',
        anchorId: 'anchor:missing',
      }],
    })
    expect(noViews[0]?.views[0]).toMatchObject({
      viewId: VIEW_A,
      coordinateSpace: 'unlocalized',
      canvasConversion: 'unavailable',
    })
    expect(noViews[0]?.views[0]).not.toHaveProperty('viewName')
    expect(noViews[0]?.views[0]).not.toHaveProperty('pointSharedMm')

    const named = projectCadReviewThreads({
      pdir: geometry,
      opinions: [{ threadId: 't-a', componentId: 'cmp-a', ruleId: 'rule' }],
      views: [{ viewId: VIEW_A, viewName: 'front' }],
      visibility: [{
        threadId: 't-a',
        componentId: 'cmp-a',
        ruleId: 'rule',
        viewId: VIEW_A,
        visibility: 'visible',
        anchorId: 'anchor:missing',
      }],
    })
    expect(named[0]?.views[0]).toMatchObject({
      viewId: VIEW_A,
      viewName: 'front',
      coordinateSpace: 'unlocalized',
    })
  })

  it('reports hinted views without shared canvas offsets as offset-required', () => {
    const unspecified = projectCadReviewThreads({
      pdir: { ...geometry, anchors: [] },
      opinions: [{
        threadId: 't-hint',
        componentId: 'cmp-c',
        ruleId: 'rule',
        locationHint: { pointMm: [7, 8] },
      }],
      views: [{ viewId: VIEW_A }],
    })
    expect(unspecified[0]?.views[0]).toMatchObject({
      viewId: VIEW_A,
      visibility: 'not_assessed',
      coordinateSpace: 'unlocalized',
      canvasConversion: 'offset-required',
    })
    expect(unspecified[0]?.views[0]).not.toHaveProperty('viewName')
    expect(unspecified[0]?.views[0]).not.toHaveProperty('pointSharedMm')
    expect(unspecified[0]?.views[0]?.reason).toBeDefined()

    const partialOffset = projectCadReviewThreads({
      pdir: { ...geometry, anchors: [] },
      opinions: [{
        threadId: 't-hint',
        componentId: 'cmp-c',
        ruleId: 'rule',
        locationHint: { pointMm: [1, 2] },
      }],
      views: [{ viewId: VIEW_A, offsetXMm: 10 }],
    })
    expect(partialOffset[0]?.views[0]).toMatchObject({
      viewId: VIEW_A,
      coordinateSpace: 'unlocalized',
      canvasConversion: 'offset-required',
    })
  })
})

/** review thread service branch coverage. */
describe('CAD review thread service coverage edges', () => {
  const CASE_ID = approvalCaseId('case-review')

  function thread(status: CadReviewThread['status'] = 'open'): CadReviewThread {
    return {
      schemaVersion: 1,
      threadId: 'thread-1',
      scope: { scopeType: 'case', caseId: 'case-review' },
      componentId: 'cmp_bracket',
      ruleId: 'feature-center',
      sourceBundleRef: {
        ref: `cad_source_bundle@${'a'.repeat(64)}`, sha256: 'a'.repeat(64), mediaType: 'application/json',
      },
      status,
      messages: [{ authorRole: 'reviewer', authorLabel: '代理师', text: '请核对孔位', at: '2026-12-24T00:00:00.000Z' }],
      attachments: [],
    }
  }

  it('maps malformed thread and note validation errors', () => {
    expect(capturedError(() => appendAgentNote({ ...thread(), threadId: '' }, {
      authorLabel: '代理', text: 'ok', at: '2026-12-24T01:00:00.000Z',
    }))).toMatchObject({ code: 'invalid_tool_input' })

    mockState.assertThread = () => { throw 'non-error-thread-validation' }
    expect(() => appendAgentNote(thread(), {
      authorLabel: '代理', text: 'ok', at: '2026-12-24T01:00:00.000Z',
    })).toThrow(/non-error-thread-validation/u)
    mockState.assertThread = null

    expect(capturedError(() => appendAgentNote(thread(), {
      authorLabel: '代理', text: '', at: '2026-12-24T01:00:00.000Z',
    }))).toMatchObject({ code: 'invalid_tool_input' })

    let calls = 0
    mockState.assertThread = () => {
      calls += 1
      if (calls === 2) throw 'non-error-next-validation'
    }
    expect(() => appendAgentNote(thread(), {
      authorLabel: '代理', text: '有效说明', at: '2026-12-24T01:00:00.000Z',
    })).toThrow(/non-error-next-validation/u)
    mockState.assertThread = null
  })

  it('rejects a verifier result whose decision is not approved', async () => {
    const approvals: ApprovalReceiptVerifier = {
      verify: async request => ({ receiptRef: request.receiptRef, issuer: 'host', decision: 'rejected' }),
    }
    await expect(closeReviewThread({
      thread: thread(),
      caseDir: tempDir('dsh-cad-cover-close-'),
      caseId: CASE_ID,
      receiptRef: `figure_review@${'c'.repeat(64)}`,
      approvals,
    })).rejects.toMatchObject({ code: 'approval-rejected' })
  })

  it('validates relocation rule ids and preserves statuses with optional refs', async () => {
    const newBundle: SourceContentRef = {
      ref: `cad_source_bundle@${'e'.repeat(64)}`, sha256: 'e'.repeat(64), mediaType: 'application/json',
    }
    const mappingRef: SourceContentRef = {
      ref: `cad_mapping_resolution@${'1'.repeat(64)}`, sha256: '1'.repeat(64), mediaType: 'application/json',
    }
    const stateRef: SourceContentRef = {
      ref: `cad_state_manifest@${'2'.repeat(64)}`, sha256: '2'.repeat(64), mediaType: 'application/json',
    }
    const resolvedFacade = {
      resolveObjects: async () => ({
        status: 'resolved' as const,
        anchors: [{ ruleId: 'feature-center', point3d: [5, 6, 7] as const, model: 0 }],
      }),
    }

    await expect(relocateThreadsForSource({
      thread: thread(),
      newBundleRef: newBundle,
      providerId: 'cad-studio',
      cadObject: 'obj',
      rule: { ruleId: 'other-rule', kind: 'feature_center' },
      facade: resolvedFacade,
    })).rejects.toMatchObject({ code: 'invalid_tool_input' })

    const openResult = await relocateThreadsForSource({
      thread: thread('open'),
      newBundleRef: newBundle,
      providerId: 'cad-studio',
      cadObject: 'obj',
      rule: { ruleId: 'feature-center', kind: 'feature_center' },
      facade: resolvedFacade,
      newMappingRef: mappingRef,
      newStateRef: stateRef,
    })
    expect(openResult).toMatchObject({
      resolved: true,
      thread: { status: 'open', mappingRef, stateRef },
    })

    const invalidatedResult = await relocateThreadsForSource({
      thread: thread('invalidated'),
      newBundleRef: newBundle,
      providerId: 'cad-studio',
      cadObject: 'obj',
      rule: { ruleId: 'feature-center', kind: 'feature_center' },
      facade: resolvedFacade,
    })
    expect(invalidatedResult.thread.status).toBe('open')
  })
})

/** review thread store branch coverage. */
describe('CAD review thread store coverage edges', () => {
  function thread(): CadReviewThread {
    return {
      schemaVersion: 1,
      threadId: 'thread-1',
      scope: { scopeType: 'case', caseId: 'case-review' },
      componentId: 'cmp_bracket',
      ruleId: 'feature-center',
      sourceBundleRef: {
        ref: `cad_source_bundle@${'a'.repeat(64)}`, sha256: 'a'.repeat(64), mediaType: 'application/json',
      },
      status: 'open',
      messages: [{ authorRole: 'reviewer', authorLabel: '代理师', text: '孔位需复核', at: '2026-12-24T00:00:00.000Z' }],
      attachments: [],
    }
  }

  function scopedWith(
    putContentAddressed: (name: string, text: string) => Promise<{ ref: string; digest: string }>,
    getArtifact: (ref: string) => Promise<{ text: string }>,
  ): Pick<CaseToolScope, 'artifacts'> {
    return {
      artifacts: {
        putArtifact: async () => { throw new Error('unused') },
        putContentAddressed,
        getArtifact,
        listArtifacts: async () => [],
      },
    }
  }

  it('saves and loads scoped threads and rejects malformed stored content', async () => {
    const value = thread()
    const text = serializeCadReviewThread(value)
    const digest = sha256Text(text)
    const ref = `cad_review_thread@${digest}`
    let storedText = text
    let storedError: () => unknown = () => { throw new Error('missing-file') }
    const scope = scopedWith(
      async (_name, body) => ({ ref: `cad_review_thread@${sha256Text(body)}`, digest: sha256Text(body) }),
      async () => {
        storedError()
        return { text: storedText }
      },
    )
    storedError = () => {}
    const saved = await saveScopedCadReviewThread(scope, value)
    expect(saved).toMatchObject({ ref, sha256: digest, text })
    const loaded = await loadScopedCadReviewThread(scope, ref)
    expect(loaded.thread).toEqual(value)

    await expect(loadScopedCadReviewThread(scope, 'not-a-thread-ref'))
      .rejects.toMatchObject({ code: 'file_conflict' })
    await expect(loadScopedCadReviewThread(scope, `cad_review_thread@${'0'.repeat(64)}`))
      .rejects.toMatchObject({ code: 'file_conflict' })

    storedText = '{"schemaVersion":1}'
    await expect(loadScopedCadReviewThread(scope, ref))
      .rejects.toMatchObject({ code: 'file_conflict' })

    mockState.parseThread = () => { throw 'parse-non-error' }
    await expectRejectedWith(loadScopedCadReviewThread(scope, ref), 'file_conflict', 'parse-non-error')
    mockState.parseThread = null

    storedError = () => { throw new Error('read-error') }
    await expectRejectedWith(loadScopedCadReviewThread(scope, ref), 'file_not_found', 'read-error')
    storedError = () => { throw 'read-non-error' }
    await expectRejectedWith(loadScopedCadReviewThread(scope, ref), 'file_not_found', 'read-non-error')
  })

  it('wraps legacy save and load failures for both Error and non-Error values', async () => {
    const caseDir = tempDir('dsh-cad-cover-thread-store-')
    await expectRejectedWith(
      saveCadReviewThread(caseDir, { ...thread(), threadId: '' }),
      'invalid_tool_input',
    )

    mockState.serializeThread = () => { throw 'serialize-non-error' }
    await expectRejectedWith(saveCadReviewThread(caseDir, thread()), 'invalid_tool_input', 'serialize-non-error')
    mockState.serializeThread = null

    await expectRejectedWith(
      loadCadReviewThread(caseDir, `cad_review_thread@${'a'.repeat(64)}`),
      'file_not_found',
    )

    mockState.getArtifactFailure = () => 'artifact-read-non-error'
    await expectRejectedWith(
      loadCadReviewThread(caseDir, `cad_review_thread@${'a'.repeat(64)}`),
      'file_not_found',
      'artifact-read-non-error',
    )
    mockState.getArtifactFailure = null
  })

  it('wraps attachment read failures for both Error and non-Error values', async () => {
    const value: CadReviewThread = {
      ...thread(),
      attachments: [{
        ref: `figure-sources/${'b'.repeat(64)}.png`,
        sha256: 'b'.repeat(64),
        mediaType: 'image/png',
      }],
    }
    await expectRejectedWith(verifyCadReviewThreadAttachments(value, async () => { throw new Error('attachment-error') }), 'file_not_found', 'attachment-error')
    await expectRejectedWith(verifyCadReviewThreadAttachments(value, async () => { throw 'attachment-non-error' }), 'file_not_found', 'attachment-non-error')
  })
})

/** source impact report branch coverage. */
describe('CAD source impact coverage edges', () => {
  const CASE_ID = 'case-impact' as CaseId
  const CASE_SCOPE = { scopeType: 'case' as const, caseId: 'case-impact' }
  const SPEC = ['## 具体实施方式', '', '电阻10与电容12分别设置在基板上。'].join('\n')
  const approvals: ApprovalReceiptVerifier = {
    verify: request => Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }),
  }

  function sourceRef(digit: string): SourceContentRef {
    const sha256 = digit.repeat(64)
    return { ref: `cad_source_bundle@${sha256}`, sha256, mediaType: 'application/json' }
  }

  function mappingRef(digit: string): SourceContentRef {
    const sha256 = digit.repeat(64)
    return { ref: `cad_mapping_resolution@${sha256}`, sha256, mediaType: 'application/json' }
  }

  function bindingRef(digit: string): SourceContentRef {
    const sha256 = digit.repeat(64)
    return { ref: `cad_binding_table@${sha256}`, sha256, mediaType: 'application/json' }
  }

  async function baseArtifact(caseDir: string): Promise<DrawingArtifact> {
    const built = await buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: {
        figure_type: 'circuit',
        numerals: { r1: '10', c1: '12' },
        circuit: {
          components: [
            { id: 'r1', kind: 'resistor', label: '10', col: 0, row: 0 },
            { id: 'c1', kind: 'capacitor', label: '12', col: 1, row: 0 },
          ],
          connections: [],
        },
      },
      typeId: 'electrical.circuit',
      caseDir,
      outputDir: join(caseDir, '04-撰写'),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'electrical.circuit' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef: `figure_review@${'b'.repeat(64)}`,
      approvals,
      specification: { text: SPEC, sourceRef: specificationSourceRef(SPEC) },
    })
    return built.artifact
  }

  function artifactWith(
    base: DrawingArtifact,
    figureId: string,
    figureNumber: number,
    sources: readonly SourceContentRef[],
    keepBaseFigure = true,
  ): DrawingArtifact {
    const figure = base.pdir.figures[0]!
    const changed: DrawingArtifact = {
      ...base,
      figureId: figureId as FigureId,
      figureNumber,
      pdir: {
        ...base.pdir,
        document: { ...base.pdir.document, sources: [...sources] },
        figures: keepBaseFigure ? [{ ...figure, id: figureId as FigureId, number: figureNumber }] : base.pdir.figures,
      },
    }
    return {
      ...changed,
      digests: { ...changed.digests, artifactDigest: recomputeDrawingArtifactDigest(changed) },
    }
  }

  function currentArtifact(
    base: DrawingArtifact,
    figureId: string,
    figureNumber: number,
    sources: readonly SourceContentRef[],
  ): CadSourceImpactCurrentArtifact {
    const artifact = artifactWith(base, figureId, figureNumber, sources)
    return {
      scope: CASE_SCOPE,
      figureId: artifact.figureId,
      figureNumber: artifact.figureNumber,
      artifactRef: `drawing_artifact@${'1'.repeat(64)}`,
      artifactDigest: artifact.digests.artifactDigest,
      pdir: artifact.pdir,
    }
  }

  function writePointer(
    caseDir: string,
    name: string,
    fields: { readonly caseId?: string; readonly figureId: string; readonly figureNumber: number; readonly artifactRef: string },
  ): string {
    const root = join(caseDir, 'figure-sources', 'current')
    mkdirSync(root, { recursive: true })
    const path = join(root, name)
    writeFileSync(path, JSON.stringify({
      version: 1,
      caseId: fields.caseId ?? CASE_ID,
      figureId: fields.figureId,
      figureNumber: fields.figureNumber,
      artifactRef: fields.artifactRef,
      artifactDigest: 'a'.repeat(64),
      sources: {
        input: { ref: `figure-sources/${'1'.repeat(64)}.input.json`, sha256: '1'.repeat(64) },
        geometry: { ref: `figure-sources/${'2'.repeat(64)}.geometry.json`, sha256: '2'.repeat(64) },
        svg: { ref: `figure-sources/${'3'.repeat(64)}.svg`, sha256: '3'.repeat(64) },
      },
    }))
    return path
  }

  it('rejects every invalid content ref and mapping combination', () => {
    const oldSource = sourceRef('a')
    const newSource = sourceRef('b')
    const oldMapping = mappingRef('c')
    const cases: CadSourceImpactChange[] = [
      { oldSourceRef: { ...oldSource, sha256: 'z'.repeat(64) }, newSourceRef: newSource },
      { oldSourceRef: { ...oldSource, mediaType: 'text/plain' }, newSourceRef: newSource },
      { oldSourceRef: { ...oldSource, ref: `cad_source_bundle@${'d'.repeat(64)}` }, newSourceRef: newSource },
      { oldSourceRef: { ...oldSource, ref: `cad_mapping_resolution@${oldSource.sha256}` }, newSourceRef: newSource },
      { oldSourceRef: oldSource, newSourceRef: newSource, oldMappingRef: oldMapping },
      { oldSourceRef: oldSource, newSourceRef: newSource, oldMappingRef: { ...oldMapping, ref: `other@${oldMapping.sha256}` }, newMappingRef: bindingRef('d') },
      { oldSourceRef: oldSource, newSourceRef: newSource, oldMappingRef: { ...oldMapping, ref: `cad_mapping_resolution@${'e'.repeat(64)}` }, newMappingRef: bindingRef('d') },
      { oldSourceRef: oldSource, newSourceRef: newSource, oldMappingRef: oldMapping, newMappingRef: bindingRef('d') },
    ]
    for (const change of cases) {
      const error = capturedError(() => buildCadSourceImpactReport(CASE_SCOPE, [], change))
      expect(error).toMatchObject({ code: 'invalid_tool_input' })
    }
  })

  it('sorts affected figures, replaces only matching sources, and handles geometry-only changes', async () => {
    const caseDir = tempDir('dsh-cad-cover-impact-sort-')
    const base = await baseArtifact(caseDir)
    const oldSource = sourceRef('4')
    const newSource = sourceRef('5')
    const unrelated = sourceRef('6')
    const artifacts = [
      currentArtifact(base, 'fig-b', 1, [oldSource, unrelated]),
      currentArtifact(base, 'fig-a', 1, [oldSource]),
      currentArtifact(base, 'fig-c', 2, [oldSource]),
    ]
    const report = buildCadSourceImpactReport(CASE_SCOPE, artifacts, {
      oldSourceRef: oldSource,
      newSourceRef: newSource,
    })
    expect(report.affectedFigures.map(figure => figure.figureId)).toEqual(['fig-a', 'fig-b', 'fig-c'])

    const geometryOnly = buildCadSourceImpactReport(
      CASE_SCOPE,
      [currentArtifact(base, 'fig-a', 1, [unrelated])],
      {
        oldSourceRef: oldSource,
        newSourceRef: newSource,
        geometryFingerprint: { old: 'volume=1', new: 'volume=2' },
      },
    )
    expect(geometryOnly.affectedFigures).toEqual([])
  })

  it('reports a missing figure identity as file conflict', async () => {
    const caseDir = tempDir('dsh-cad-cover-impact-figure-')
    const base = await baseArtifact(caseDir)
    const oldSource = sourceRef('4')
    const newSource = sourceRef('5')
    const artifact: CadSourceImpactCurrentArtifact = {
      ...currentArtifact(base, 'fig-1', 1, [oldSource]),
      figureId: 'fig-missing' as FigureId,
    }
    const error = capturedError(() => buildCadSourceImpactReport(CASE_SCOPE, [artifact], {
      oldSourceRef: oldSource,
      newSourceRef: newSource,
    }))
    expect(error).toMatchObject({ code: 'file_conflict' })
  })

  it('rejects a report write receipt that does not match the canonical text', async () => {
    const oldSource = sourceRef('4')
    const newSource = sourceRef('5')
    const change: CadSourceImpactChange = { oldSourceRef: oldSource, newSourceRef: newSource }
    const readers: CadSourceImpactReader[] = [
      {
        scope: CASE_SCOPE,
        listCurrentArtifacts: async () => [],
        writeReport: async text => ({
          ref: `cad_source_impact@${sha256Text(text)}`,
          sha256: sha256Text(text),
          mediaType: 'text/plain',
        }),
      },
      {
        scope: CASE_SCOPE,
        listCurrentArtifacts: async () => [],
        writeReport: async text => ({
          ref: `cad_source_impact@${'0'.repeat(64)}`,
          sha256: sha256Text(text),
          mediaType: 'application/json',
        }),
      },
      {
        scope: CASE_SCOPE,
        listCurrentArtifacts: async () => [],
        writeReport: async () => ({
          ref: `cad_source_impact@${'0'.repeat(64)}`,
          sha256: '0'.repeat(64),
          mediaType: 'application/json',
        }),
      },
    ]
    for (const reader of readers) {
      await expectRejectedWith(generateCadSourceImpactReport(reader, change), 'file_conflict')
    }
  })

  it('handles missing, escaping, and unreadable current pointer directories', async () => {
    const scope = CASE_SCOPE
    const missing = tempDir('dsh-cad-cover-impact-missing-')
    await expect(createLegacyCadSourceImpactReader(missing, scope).listCurrentArtifacts())
      .resolves.toEqual([])

    const escapedRoot = tempDir('dsh-cad-cover-impact-escape-')
    const outside = tempDir('dsh-cad-cover-impact-outside-')
    mkdirSync(join(escapedRoot, 'figure-sources'), { recursive: true })
    symlinkSync(outside, join(escapedRoot, 'figure-sources', 'current'), 'dir')
    await expect(createLegacyCadSourceImpactReader(escapedRoot, scope).listCurrentArtifacts())
      .rejects.toMatchObject({ code: 'path_not_allowed' })

    const failing = tempDir('dsh-cad-cover-impact-failing-')
    const failures: readonly { readonly value: unknown; readonly message: string }[] = [
      { value: 'plain-error', message: 'plain-error' },
      { value: null, message: 'null' },
      { value: new Error('no-code'), message: 'no-code' },
      { value: Object.assign(new Error('access-denied'), { code: 'EACCES' }), message: 'access-denied' },
    ]
    for (const failure of failures) {
      mockState.readdirFailure = () => failure.value
      await expectRejectedWith(
        createLegacyCadSourceImpactReader(failing, scope).listCurrentArtifacts(),
        'tool_execution_failed',
        failure.message,
      )
    }
    mockState.readdirFailure = () => ({ code: 'ENOENT' })
    await expect(createLegacyCadSourceImpactReader(failing, scope).listCurrentArtifacts())
      .resolves.toEqual([])
    mockState.readdirFailure = null
  })

  it('skips non-current pointers and rejects case, artifact, and figure mismatches', async () => {
    const scope = CASE_SCOPE
    const ghostDir = tempDir('dsh-cad-cover-impact-ghost-')
    mockState.readdirEntries = [{ name: 'ghost.json', isFile: () => true }]
    await expect(createLegacyCadSourceImpactReader(ghostDir, scope).listCurrentArtifacts())
      .resolves.toEqual([])
    mockState.readdirEntries = null

    const caseMismatchDir = tempDir('dsh-cad-cover-impact-case-')
    const base = await baseArtifact(caseMismatchDir)
    const stored = await putContentAddressed(caseMismatchDir, 'drawing_artifact', canonicalJson(base))
    writePointer(caseMismatchDir, 'fig1.json', {
      caseId: 'other-case',
      figureId: 'fig-1',
      figureNumber: 1,
      artifactRef: stored.ref,
    })
    await expectRejectedWith(
      createLegacyCadSourceImpactReader(caseMismatchDir, scope).listCurrentArtifacts(),
      'file_conflict',
      'other-case',
    )

    const versionDir = tempDir('dsh-cad-cover-impact-version-')
    const versionStored = await putContentAddressed(versionDir, 'drawing_artifact', JSON.stringify({ version: 1 }))
    writePointer(versionDir, 'fig1.json', {
      figureId: 'fig-1',
      figureNumber: 1,
      artifactRef: versionStored.ref,
    })
    await expect(createLegacyCadSourceImpactReader(versionDir, scope).listCurrentArtifacts())
      .resolves.toEqual([])

    const parseDir = tempDir('dsh-cad-cover-impact-parse-')
    const parseStored = await putContentAddressed(parseDir, 'drawing_artifact', JSON.stringify({ version: 2 }))
    writePointer(parseDir, 'fig1.json', {
      figureId: 'fig-1',
      figureNumber: 1,
      artifactRef: parseStored.ref,
    })
    await expectRejectedWith(
      createLegacyCadSourceImpactReader(parseDir, scope).listCurrentArtifacts(),
      'file_conflict',
      '不可解析',
    )

    mockState.parseArtifact = () => { throw 'artifact-parse-non-error' }
    await expectRejectedWith(createLegacyCadSourceImpactReader(parseDir, scope).listCurrentArtifacts(), 'file_conflict', 'artifact-parse-non-error')
    mockState.parseArtifact = null

    const mismatchDir = tempDir('dsh-cad-cover-impact-mismatch-')
    const mismatchBase = await baseArtifact(mismatchDir)
    const mismatchStored = await putContentAddressed(mismatchDir, 'drawing_artifact', canonicalJson(mismatchBase))
    writePointer(mismatchDir, 'fig1.json', {
      figureId: 'fig-other',
      figureNumber: 1,
      artifactRef: mismatchStored.ref,
    })
    await expectRejectedWith(createLegacyCadSourceImpactReader(mismatchDir, scope).listCurrentArtifacts(), 'file_conflict', '图身份不符')
    writePointer(mismatchDir, 'fig1.json', {
      figureId: 'fig-1',
      figureNumber: 9,
      artifactRef: mismatchStored.ref,
    })
    await expectRejectedWith(createLegacyCadSourceImpactReader(mismatchDir, scope).listCurrentArtifacts(), 'file_conflict', '图身份不符')
  })
})
