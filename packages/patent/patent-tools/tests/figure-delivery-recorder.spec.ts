import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  artifactRef,
  FigureCapabilityError,
  sha256Hex,
  type DrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { createFigureDeliveryRecorder, createScopedFigureDeliveryRecorder } from '../src/figure/capabilities.ts'
import { createMemoryFigurePort } from './managed-scope-fixture.ts'

/** 最小 v2 artifact；交付记录器只读取 `chain` 与 `digests`。 */
function artifact(chain: DrawingArtifact['chain'] = {
  checkedSvgSha256: '1'.repeat(64),
  deliveredSvgSha256: '2'.repeat(64),
}): DrawingArtifact {
  return {
    version: 2,
    caseId: 'case-1' as never,
    figureId: 'fig-1' as never,
    figureNumber: 1,
    pdir: {
      document: {
        version: 1,
        caseId: 'case-1' as never,
        applicationType: 'invention',
        components: [],
        relations: [],
        sources: [],
      },
      figures: [],
    },
    supportingEvidence: [],
    typeRef: { id: 'dot.raw', version: 1, registryVersion: 1, digest: '3'.repeat(64) },
    styleRef: { id: 'cnipa', version: 1, digest: '4'.repeat(64), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    digests: {
      caseSourceDigest: '5'.repeat(64),
      caseSemanticDigest: '6'.repeat(64),
      figureSourceDigest: '7'.repeat(64),
      configDigest: '8'.repeat(64),
      environmentDigest: '9'.repeat(64),
      artifactDigest: 'a'.repeat(64),
      ruleVersion: '1',
    },
    chain,
  }
}

describe('figure delivery recorder', () => {
  it('previews and records a content-addressed artifact with DOCX and manifest digests', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-delivery-recorder-'))
    try {
      const recorder = createFigureDeliveryRecorder()
      const source = artifact()
      const manifestText = '{"version":1}\n'
      const request = {
        caseDir,
        artifact: source,
        docxSha256: 'b'.repeat(64),
        manifestText,
      }
      const preview = recorder.preview(request)
      expect(preview.artifactRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
      expect(preview.manifestSha256).toBe(sha256Hex(manifestText))
      expect(preview.artifactDigest).toBe(source.digests.artifactDigest)
      await expect(getArtifact(caseDir, preview.artifactRef)).rejects.toThrow()

      const recorded = await recorder.record(request)
      expect(recorded).toEqual(preview)
      const stored = await getArtifact(caseDir, recorded.artifactRef)
      const storedArtifact = JSON.parse(stored.text) as DrawingArtifact
      expect(storedArtifact.chain).toMatchObject({
        docxSha256: 'b'.repeat(64),
        deliveryManifestSha256: preview.manifestSha256,
      })
      expect(artifactRef(storedArtifact)).toBe(recorded.artifactRef)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('adds a delivered PDF hash and is idempotent for identical delivery facts', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-delivery-recorder-'))
    try {
      const recorder = createFigureDeliveryRecorder()
      const request = {
        caseDir,
        artifact: artifact(),
        docxSha256: 'b'.repeat(64),
        manifestText: '{"version":1}\n',
        pdfSha256: 'c'.repeat(64),
      }
      const first = await recorder.record(request)
      const second = await recorder.record(request)
      expect(second).toEqual(first)
      const stored = JSON.parse((await getArtifact(caseDir, first.artifactRef)).text) as DrawingArtifact
      expect(stored.chain.pdfSha256).toBe('c'.repeat(64))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reports a content-addressed write failure', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-delivery-recorder-'))
    try {
      const file = join(root, 'not-a-dir')
      writeFileSync(file, 'x')
      const recorder = createFigureDeliveryRecorder()
      await expect(recorder.record({
        caseDir: file,
        artifact: artifact(),
        docxSha256: 'b'.repeat(64),
        manifestText: '{"version":1}\n',
      })).rejects.toThrow(/交付引用写入失败/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns the existing reference when the chain already records the same delivery', () => {
    const recorder = createFigureDeliveryRecorder()
    const manifestText = '{"version":1}\n'
    const source = artifact({
      checkedSvgSha256: '1'.repeat(64),
      deliveredSvgSha256: '2'.repeat(64),
      docxSha256: 'b'.repeat(64),
      deliveryManifestSha256: sha256Hex(manifestText),
    })
    const preview = recorder.preview({
      caseDir: '/tmp/unused',
      artifact: source,
      docxSha256: 'b'.repeat(64),
      manifestText,
    })
    expect(preview.artifactRef).toBe(artifactRef(source))
  })

  it('rejects a delivery chain that already records a different DOCX digest', () => {
    const recorder = createFigureDeliveryRecorder()
    const source = artifact({
      checkedSvgSha256: '1'.repeat(64),
      deliveredSvgSha256: '2'.repeat(64),
      docxSha256: 'd'.repeat(64),
    })
    expect(() => recorder.preview({
      caseDir: '/tmp/unused',
      artifact: source,
      docxSha256: 'b'.repeat(64),
      manifestText: '{"version":1}\n',
    })).toThrow(FigureCapabilityError)
  })

  it('records delivery through a managed scope and binds exact inputs on the candidate', async () => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor({ action: 'figure.delivery' })
    const recorder = createScopedFigureDeliveryRecorder(scope)
    const source = artifact()
    const manifestText = '{"version":1}\n'
    const request = {
      caseDir: '/unused',
      artifact: source,
      docxSha256: 'b'.repeat(64),
      manifestText,
      pdfSha256: 'c'.repeat(64),
    }
    expect(recorder.preview(request).artifactRef).toMatch(/^drawing_artifact@/u)
    const recorded = await recorder.record(request)
    const stored = JSON.parse((await port.artifacts.getArtifact(recorded.artifactRef)).text) as DrawingArtifact
    expect(stored.chain).toMatchObject({
      docxSha256: 'b'.repeat(64),
      deliveryManifestSha256: sha256Hex(manifestText),
      pdfSha256: 'c'.repeat(64),
    })
    expect(port.candidateCalls.at(-1)?.inputRefs).toEqual([
      artifactRef(source),
      'b'.repeat(64),
      sha256Hex(manifestText),
      'c'.repeat(64),
    ])

    await recorder.record({
      caseDir: '/unused',
      artifact: source,
      docxSha256: 'd'.repeat(64),
      manifestText: '{"version":2}\n',
    })
    expect(port.candidateCalls.at(-1)?.inputRefs).toHaveLength(3)
  })

  it('preserves structured protocol failures from scoped artifact writes', async () => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor()
    const recorder = createScopedFigureDeliveryRecorder({
      ...scope,
      artifacts: {
        ...scope.artifacts,
        putContentAddressed: async () => {
          throw new PatentCaseProtocolError('RESTRICTION_CHANGED', 'restriction changed')
        },
      },
    })
    const failure = recorder.record({
      caseDir: '/unused',
      artifact: artifact(),
      docxSha256: 'b'.repeat(64),
      manifestText: '{"version":1}\n',
    })
    await expect(failure).rejects.toBeInstanceOf(PatentCaseProtocolError)
    await expect(failure).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
  })

  it('defers candidate registration when an enclosing filing operation owns the candidate', async () => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor({ action: 'filing.formal' })
    const recorder = createScopedFigureDeliveryRecorder(scope, { deferCandidate: true })
    const source = artifact()
    const manifestText = '{"version":1}\n'
    const recorded = await recorder.record({
      caseDir: '/unused',
      artifact: source,
      docxSha256: 'b'.repeat(64),
      manifestText,
    })
    expect(port.candidateCalls).toHaveLength(0)
    const stored = JSON.parse((await port.artifacts.getArtifact(recorded.artifactRef)).text) as DrawingArtifact
    expect(stored.chain).toMatchObject({
      docxSha256: 'b'.repeat(64),
      deliveryManifestSha256: sha256Hex(manifestText),
    })
  })

  it('reports managed delivery write failures without touching the legacy directory', async () => {
    const port = createMemoryFigurePort()
    const scope = port.scopeFor()
    const recorder = createScopedFigureDeliveryRecorder({
      ...scope,
      artifacts: {
        ...scope.artifacts,
        putContentAddressed: async () => { throw 'managed write failed' },
      },
    })
    const stringFailure = recorder.record({
      caseDir: '/unused',
      artifact: artifact(),
      docxSha256: 'b'.repeat(64),
      manifestText: '{"version":1}\n',
    })
    await expect(stringFailure).rejects.toMatchObject({ code: 'artifact-unreadable' })
    await expect(stringFailure).rejects.toThrow('managed write failed')
    const errorRecorder = createScopedFigureDeliveryRecorder({
      ...scope,
      artifacts: {
        ...scope.artifacts,
        putContentAddressed: async () => { throw new Error('managed error write failed') },
      },
    })
    const errorFailure = errorRecorder.record({
      caseDir: '/unused',
      artifact: artifact(),
      docxSha256: 'b'.repeat(64),
      manifestText: '{"version":1}\n',
    })
    await expect(errorFailure).rejects.toMatchObject({ code: 'artifact-unreadable' })
    await expect(errorFailure).rejects.toThrow('managed error write failed')
  })
})
