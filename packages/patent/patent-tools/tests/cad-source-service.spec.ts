import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import type { Digest, MatterId } from '@deepseek-ai/dsh-patent-case'
import type { CandidateRegistration } from '@deepseek-ai/dsh-patent-case-tools'
import type { CadSourceScope, SourceContentRef } from '@deepseek-ai/dsh-patent-core'
import { readCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  createLegacyCadSourceImportPort,
  createManagedCadSourceImport,
  createPatentCadSourceFacade,
  importCadSource,
} from '../src/figure/cad-source-service.ts'
import type { PatentCadSourceProvider } from '../src/figure/cad-source-service.ts'
import { createLegacyCadByteStore } from '../src/figure/pdir/cad-binary-cas.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const tempDirs: string[] = []
const SCOPE: CadSourceScope = { scopeType: 'case', caseId: 'fixture-case' }
const MATTER = 'matter-1' as MatterId

function tempCase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cad-source-service-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const PROVIDER: PatentCadSourceProvider = {
  providerId: 'cad-studio',
  kind: 'cad-studio',
  adapterVersion: '0.50.0-fixture',
  capabilities: ['resolve-objects'],
  resolveObjects: request => Promise.resolve({
    status: 'resolved',
    anchors: request.rules.map((rule, model) => ({
      ruleId: rule.ruleId,
      point3d: [model, model + 1, model + 2],
      model,
    })),
  }),
}

describe('patentCadSources facade', () => {
  it('registers, lists, routes, and disposes providers without fallback', async () => {
    const facade = createPatentCadSourceFacade()
    const dispose = facade.registerProvider(PROVIDER)
    expect(facade.listProviders()).toEqual([{
      providerId: 'cad-studio',
      kind: 'cad-studio',
      adapterVersion: '0.50.0-fixture',
      capabilities: ['resolve-objects'],
    }])
    const bundle: SourceContentRef = { ref: `cad_source_bundle@${'a'.repeat(64)}`, sha256: 'a'.repeat(64), mediaType: 'application/json' }
    const resolution = await facade.resolveObjects('cad-studio', {
      bundle,
      cadObject: 'cad-studio://fixture/BasePlate',
      rules: [{ ruleId: 'outer', kind: 'material_surface' }],
    })
    expect(resolution).toEqual({
      status: 'resolved',
      anchors: [{ ruleId: 'outer', point3d: [0, 1, 2], model: 0 }],
    })
    expect(() => facade.registerProvider(PROVIDER)).toThrow(/已注册/u)
    dispose()
    dispose()
    expect(facade.listProviders()).toEqual([])
    expect(() => facade.registerProvider(PROVIDER)).not.toThrow()
    await expect(facade.resolveObjects('other', {
      bundle,
      cadObject: 'other:1',
      rules: [],
    })).rejects.toMatchObject({ code: 'setup_required' })
  })

  it('publishes the facade through the owning Cordis effect and withdraws it on disposal', async () => {
    const root = trackContext(new Context())
    const facade = createPatentCadSourceFacade()
    const fiber = await root.plugin({
      name: 'cad-source-publisher-test',
      apply: (child) => { child.effect(() => child.provide('patentCadSources', facade)) },
    })
    const bridge = await root.plugin({
      name: 'cad-source-bridge-test',
      inject: ['patentCadSources'],
      apply: (child) => {
        const service = child.get('patentCadSources')
        if (service === undefined) throw new Error('CAD source facade unavailable')
        child.effect(() => service.registerProvider(PROVIDER))
      },
    })
    let seen: unknown
    let resolved = false
    await root.plugin({
      name: 'cad-source-consumer-test',
      inject: ['patentCadSources'],
      apply: async (child) => {
        seen = child.get('patentCadSources')
        const service = child.get('patentCadSources')
        if (service === undefined) return
        resolved = (await service.resolveObjects('cad-studio', {
          bundle: { ref: `cad_source_bundle@${'a'.repeat(64)}`, sha256: 'a'.repeat(64), mediaType: 'application/json' },
          cadObject: 'cad-studio://fixture/BasePlate',
          rules: [{ ruleId: 'outer', kind: 'material_surface' }],
        })).status === 'resolved'
      },
    })
    expect(seen).toBe(facade)
    expect(resolved).toBe(true)
    const otherRealm = new Context()
    const otherFacade = createPatentCadSourceFacade()
    otherRealm.provide('patentCadSources', otherFacade)
    expect(root.get('patentCadSources')).toBe(facade)
    expect(otherRealm.get('patentCadSources')).toBe(otherFacade)
    await bridge.dispose()
    expect(facade.listProviders()).toEqual([])
    await fiber.dispose()
    expect(root.get('patentCadSources')).toBeUndefined()
  })
})

describe('host CAD source import', () => {
  it('writes authored bytes and bundle into the legacy scope without UTF-8 conversion of binaries', async () => {
    const caseDir = tempCase()
    const fcstd = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00])
    const step = new TextEncoder().encode('ISO-10303-21;\nEND-ISO-10303-21;\n')
    const result = await importCadSource({
      scope: SCOPE,
      provider: { providerId: 'cad-studio', adapterVersion: '0.50.0-fixture', kernel: { name: 'FreeCAD', version: '1.1.3' } },
      sourceFiles: [{ bytes: fcstd, role: 'feature_document', format: 'FCStd', encoding: 'binary', nameHint: 'bracket.FCStd' }],
      exportFiles: [{ bytes: step, format: 'STEP', options: { schema: 'AP214' } }],
    }, createLegacyCadSourceImportPort(caseDir, SCOPE))

    expect(result.evidenceLevel).toBe('authored')
    expect(result.bundle.ref).toMatch(/^cad_source_bundle@[0-9a-f]{64}$/u)
    const stored = await readCadResource(caseDir, SCOPE, result.bundle.ref)
    expect(JSON.parse(stored.text)).toMatchObject({
      evidenceLevel: 'authored',
      sourceFiles: [{ format: 'FCStd', encoding: 'binary' }],
      exportFiles: [{ format: 'STEP', unit: 'mm' }],
    })
    const bytes = createLegacyCadByteStore(caseDir)
    expect(Array.from(await bytes.read(result.sourceFiles[0]!.ref))).toEqual(Array.from(fcstd))
    expect(await bytes.read(result.exportFiles[0]!.ref)).toEqual(step)
  })

  it('derives export-only and reference-only levels and requires limitations for the latter', async () => {
    const caseDir = tempCase()
    const port = createLegacyCadSourceImportPort(caseDir, SCOPE)
    const step = new TextEncoder().encode('ISO-10303-21;\n')
    const exported = await importCadSource({
      scope: SCOPE,
      provider: { providerId: 'manual-import', adapterVersion: 'fixture-v1' },
      sourceFiles: [],
      exportFiles: [{ bytes: step, format: 'STEP', options: {} }],
      limitations: ['不能从此包重建建模过程'],
    }, port)
    expect(exported.evidenceLevel).toBe('export-only')

    await expect(importCadSource({
      scope: SCOPE,
      provider: { providerId: 'manual-import', adapterVersion: 'fixture-v1' },
      sourceFiles: [],
      exportFiles: [],
    }, port)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    const reference = await importCadSource({
      scope: SCOPE,
      provider: { providerId: 'manual-import', adapterVersion: 'fixture-v1' },
      sourceFiles: [],
      exportFiles: [],
      limitations: ['仅参考图'],
    }, port)
    expect(reference.evidenceLevel).toBe('reference-only')
  })

  it('uses managed object writes and exposes one explicit candidate commit for all imported objects', async () => {
    const objects = new Map<Digest, Uint8Array>()
    let committed: readonly Digest[] | undefined
    const scope = {
      async putObject(content: string | Uint8Array) {
        if (typeof content === 'string') throw new Error('import must encode bytes explicitly')
        const digest = `sha256:${createHash('sha256').update(content).digest('hex')}` as Digest
        objects.set(digest, new Uint8Array(content))
        return { digest, byteLength: content.byteLength }
      },
      async readObject(digest: Digest) {
        const bytes = objects.get(digest)
        if (bytes === undefined) throw new Error('missing test object')
        return { matterId: MATTER, digest, byteLength: bytes.byteLength, bytes }
      },
      async registerCandidate(options?: { readonly artifactDigests?: readonly Digest[] }) {
        committed = options?.artifactDigests
        return {
          status: 'recorded' as const,
          candidateId: 'candidate-1' as CandidateRegistration['candidateId'],
          candidateRecordId: `sha256:${'f'.repeat(64)}` as Digest,
          artifactRefs: [],
        }
      },
    }
    const managed = createManagedCadSourceImport(scope)
    const step = new TextEncoder().encode('ISO-10303-21;\n')
    const result = await importCadSource({
      scope: { scopeType: 'project', matterId: 'matter-1', projectId: 'project-a' },
      provider: { providerId: 'manual-import', adapterVersion: 'fixture-v1' },
      sourceFiles: [],
      exportFiles: [{ bytes: step, format: 'STEP', options: {} }],
      limitations: ['不能从此包重建建模过程'],
    }, managed.port)
    await managed.registerCandidate()

    expect(committed).toHaveLength(2)
    expect(committed).toContain(result.exportFiles[0]!.ref as Digest)
    expect(objects.has(`sha256:${result.bundle.sha256}` as Digest)).toBe(true)
  })
})
