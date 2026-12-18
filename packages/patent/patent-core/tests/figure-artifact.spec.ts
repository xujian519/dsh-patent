import { describe, expect, it } from 'vitest'
import {
  FigureArtifactError,
  LegacyArtifactError,
  assertLegacyArtifact,
  contentDigest,
  environmentDigest,
  fontDigestState,
  isDrawingArtifactV2,
  isLegacyDrawingArtifact,
  legacySemanticDigest,
  parseDrawingArtifactJson,
  parseLegacyArtifactJson,
  readDrawingArtifactVersion,
  recomputeDrawingArtifactDigest,
  recomputeLegacyArtifactDigest,
} from '@deepseek-ai/dsh-patent-core'
import type { DrawingArtifact, LegacyDrawingArtifact, PdirSemantic } from '@deepseek-ai/dsh-patent-core'
import { SOURCE_MEDIA_TYPES } from '../src/figure/pdir.ts'
import type { CaseId, FigureId } from '../src/figure/pdir.ts'

/** v1/v2 制品的 JSON 边界：版本分派、身份、形状与摘要校验。 */

function artifact(): DrawingArtifact {
  const engine = {
    renderer: 'svg-emitter' as const,
    version: '1',
    environment: {
      fontFiles: [{ family: 'Noto Sans CJK', sha256: 'a'.repeat(64) }],
      platform: 'darwin',
    },
  }
  const pdir: PdirSemantic = {
    document: {
      version: 1,
      caseId: 'case-1' as never,
      applicationType: 'invention',
      components: [],
      relations: [],
      sources: [],
    },
    figures: [{
      id: 'fig-1' as never,
      number: 1,
      typeId: 'dot.raw',
      views: [],
      components: [],
      relations: [],
      payload: { version: 1, dot: 'digraph {}' },
      annotations: [],
      constraints: [],
      issues: [],
    }],
  }
  const base: DrawingArtifact = {
    version: 2,
    caseId: 'case-1' as never,
    figureId: 'fig-1' as never,
    figureNumber: 1,
    pdir,
    supportingEvidence: [],
    typeRef: { id: 'dot.raw', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine,
    digests: {
      caseSourceDigest: '1'.repeat(64),
      caseSemanticDigest: '2'.repeat(64),
      figureSourceDigest: '3'.repeat(64),
      configDigest: 'e'.repeat(64),
      environmentDigest: environmentDigest(engine),
      artifactDigest: '',
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: '4'.repeat(64), deliveredSvgSha256: '5'.repeat(64) },
  }
  return { ...base, digests: { ...base.digests, artifactDigest: recomputeDrawingArtifactDigest(base) } }
}

type MutableRecord = Record<string, unknown>

function mutated(change: (value: MutableRecord) => void): string {
  const value = JSON.parse(JSON.stringify(artifact())) as MutableRecord
  change(value)
  return JSON.stringify(value)
}

function legacyArtifact(): LegacyDrawingArtifact {
  const engine = {
    renderer: 'freecad-techdraw' as const,
    version: '1.1.3',
    environment: {
      fontFiles: [{ family: 'Noto Sans CJK', sha256: 'f'.repeat(64) }],
      platform: 'darwin',
    },
  }
  const inputSha256 = '1'.repeat(64)
  const base: LegacyDrawingArtifact = {
    version: 1,
    caseId: 'case-1' as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: 1,
    inputContent: { ref: 'legacy-input.json', sha256: inputSha256, mediaType: 'application/json' },
    supportingEvidence: [],
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: '2'.repeat(64) },
    styleRef: { id: 'cnipa', version: 1, digest: '3'.repeat(64), chain: [], overrides: [] },
    engine,
    digests: {
      figureSourceDigest: '4'.repeat(64),
      configDigest: '5'.repeat(64),
      environmentDigest: environmentDigest(engine),
      artifactDigest: '',
      ruleVersion: '1',
      legacySemanticDigest: legacySemanticDigest(inputSha256, [
        { componentId: 'comp-1', numeral: '1' },
      ]),
    },
    chain: { checkedSvgSha256: '6'.repeat(64), deliveredSvgSha256: '7'.repeat(64) },
  }
  return { ...base, digests: { ...base.digests, artifactDigest: recomputeLegacyArtifactDigest(base) } }
}

function mutatedLegacy(change: (value: MutableRecord) => void): string {
  const value = JSON.parse(JSON.stringify(legacyArtifact())) as MutableRecord
  change(value)
  return JSON.stringify(value)
}

function expectCode(text: string, code: FigureArtifactError['code']): void {
  let failure: unknown
  try {
    parseDrawingArtifactJson(text)
  } catch (error) {
    failure = error
  }
  expect(failure).toMatchObject({ code })
}

function expectLegacyCode(text: string, code: LegacyArtifactError['code']): void {
  let failure: unknown
  try {
    parseLegacyArtifactJson(text)
  } catch (error) {
    failure = error
  }
  expect(failure).toMatchObject({ code })
}

describe('legacySemanticDigest', () => {
  it('按 componentId 排序后计算，输入顺序不影响摘要', () => {
    const inputSha256 = 'a'.repeat(64)
    const forward = legacySemanticDigest(inputSha256, [
      { componentId: 'a', numeral: '1' },
      { componentId: 'b', numeral: '2' },
    ])
    const reversed = legacySemanticDigest(inputSha256, [
      { componentId: 'b', numeral: '2' },
      { componentId: 'a', numeral: '1' },
    ])
    expect(forward).toBe(reversed)
    expect(forward).toMatch(/^[0-9a-f]{64}$/)
  })

  it('相同 componentId 的比较按稳定顺序处理', () => {
    const inputSha256 = 'a'.repeat(64)
    const numerals = [
      { componentId: 'a', numeral: '2' },
      { componentId: 'a', numeral: '1' },
    ]
    const digest = legacySemanticDigest(inputSha256, numerals)
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
    expect(digest).toBe(contentDigest({ inputSha256, numerals }))
    expect(legacySemanticDigest(inputSha256, [...numerals].reverse())).not.toBe(digest)
  })

  it('标号或输入摘要不同时摘要不同', () => {
    const inputSha256 = 'a'.repeat(64)
    const base = legacySemanticDigest(inputSha256, [{ componentId: 'a', numeral: '1' }])
    expect(legacySemanticDigest(inputSha256, [{ componentId: 'a', numeral: '2' }])).not.toBe(base)
    expect(legacySemanticDigest('b'.repeat(64), [{ componentId: 'a', numeral: '1' }])).not.toBe(base)
  })
})

describe('v1 legacy drawing artifact JSON', () => {
  it('round-trips a legacy artifact and dispatches its version', () => {
    const value = legacyArtifact()
    const parsed = parseLegacyArtifactJson(JSON.stringify(value))
    expect(parsed).toEqual(value)
    expect(() => { assertLegacyArtifact(parsed) }).not.toThrow()
    expect(readDrawingArtifactVersion(parsed)).toBe(1)
    expect(isLegacyDrawingArtifact(parsed)).toBe(true)
    expect(isDrawingArtifactV2(parsed)).toBe(false)
  })

  it('rejects malformed JSON, non-objects and unpublished versions', () => {
    expectLegacyCode('{', 'shape-invalid')
    expectLegacyCode('null', 'shape-invalid')
    expectLegacyCode('[]', 'shape-invalid')
    expectLegacyCode(JSON.stringify({ version: 3 }), 'unknown-version')
    expectLegacyCode(JSON.stringify({}), 'unknown-version')
    expect(() => parseLegacyArtifactJson(JSON.stringify({ ...legacyArtifact(), version: 2 })))
      .toThrow(/只接受 version 1/)
  })

  it.each([
    ['caseId', (value: MutableRecord) => { delete value['caseId'] }, /caseId/],
    ['figureId', (value: MutableRecord) => { value['figureId'] = '' }, /figureId/],
    ['figureNumber', (value: MutableRecord) => { value['figureNumber'] = 0 }, /figureNumber/],
    ['inputContent', (value: MutableRecord) => { delete value['inputContent'] }, /inputContent/],
    ['inputContent.sha256', (value: MutableRecord) => {
      (value['inputContent'] as MutableRecord)['sha256'] = 'short'
    }, /inputContent\.sha256/],
    ['supportingEvidence', (value: MutableRecord) => { value['supportingEvidence'] = {} }, /supportingEvidence/],
    ['typeRef.id', (value: MutableRecord) => { (value['typeRef'] as MutableRecord)['id'] = '' }, /typeRef\.id/],
    ['styleRef.chain', (value: MutableRecord) => {
      (value['styleRef'] as MutableRecord)['chain'] = [{ id: '', version: 1 }]
    }, /styleRef\.chain/],
    ['engine.renderer', (value: MutableRecord) => {
      (value['engine'] as MutableRecord)['renderer'] = 'browser'
    }, /engine\.renderer/],
    ['chain.checkedSvgSha256', (value: MutableRecord) => {
      (value['chain'] as MutableRecord)['checkedSvgSha256'] = 'short'
    }, /chain\.checkedSvgSha256/],
    ['digests', (value: MutableRecord) => { delete value['digests'] }, /digests/],
    ['digests.legacySemanticDigest', (value: MutableRecord) => {
      (value['digests'] as MutableRecord)['legacySemanticDigest'] = 'short'
    }, /legacySemanticDigest/],
  ])('rejects an invalid %s as a typed shape error', (_label, change, pattern) => {
    const text = mutatedLegacy(change)
    expect(() => parseLegacyArtifactJson(text)).toThrow(pattern)
    expectLegacyCode(text, 'shape-invalid')
  })

  it('rejects a legacy artifact carrying pdir and tampered digests', () => {
    expect(() => parseLegacyArtifactJson(JSON.stringify({ ...legacyArtifact(), pdir: {} })))
      .toThrow(/不得包含 pdir/)
    const value = legacyArtifact()
    const badEnvironment = {
      ...value,
      digests: { ...value.digests, environmentDigest: '9'.repeat(64) },
    }
    expect(() => { assertLegacyArtifact(badEnvironment) }).toThrow(/environmentDigest/)
    const badArtifact = {
      ...value,
      digests: { ...value.digests, artifactDigest: '9'.repeat(64) },
    }
    expect(() => { assertLegacyArtifact(badArtifact) }).toThrow(/artifactDigest/)
    expectLegacyCode(JSON.stringify(badArtifact), 'digest-mismatch')
    const badInput = {
      ...value,
      inputContent: { ...value.inputContent, sha256: 'short' },
    }
    expect(() => { assertLegacyArtifact(badInput) }).toThrow(/inputContent\.sha256/)
    const badSemanticBase = {
      ...value,
      digests: { ...value.digests, legacySemanticDigest: 'short' },
    }
    const badSemantic = {
      ...badSemanticBase,
      digests: {
        ...badSemanticBase.digests,
        artifactDigest: recomputeLegacyArtifactDigest(badSemanticBase),
      },
    }
    expect(() => { assertLegacyArtifact(badSemantic) }).toThrow(/legacySemanticDigest/)
  })

  it('recomputes the legacy artifact digest from its covered fields', () => {
    const value = legacyArtifact()
    expect(recomputeLegacyArtifactDigest(value)).toBe(value.digests.artifactDigest)
    const changed = {
      ...value,
      styleRef: { ...value.styleRef, digest: '9'.repeat(64) },
    }
    expect(recomputeLegacyArtifactDigest(changed)).not.toBe(value.digests.artifactDigest)
    const chainChanged = {
      ...value,
      chain: { ...value.chain, pdfSha256: '8'.repeat(64) },
    }
    expect(recomputeLegacyArtifactDigest(chainChanged)).toBe(value.digests.artifactDigest)
  })

  it('environmentDigest is font-order independent and fontDigestState reports completeness', () => {
    const engine = legacyArtifact().engine
    const fonts = [
      { family: 'Noto Sans CJK', sha256: 'a'.repeat(64) },
      { family: 'Source Han Sans', sha256: 'b'.repeat(64) },
    ]
    const forward = { ...engine, environment: { ...engine.environment, fontFiles: fonts } }
    const reversed = {
      ...engine,
      environment: { ...engine.environment, fontFiles: [...fonts].reverse() },
    }
    expect(environmentDigest(forward)).toBe(environmentDigest(reversed))
    expect(fontDigestState(forward)).toBe('recorded')
    expect(fontDigestState({ ...engine, environment: { ...engine.environment, fontFiles: [] } })).toBe('missing')
    expect(fontDigestState({
      ...engine,
      environment: { ...engine.environment, fontFiles: [{ family: 'Broken', sha256: 'short' }] },
    })).toBe('missing')
  })
})

describe('v2 drawing artifact JSON', () => {
  it('round-trips a complete artifact', () => {
    const value = artifact()
    expect(parseDrawingArtifactJson(JSON.stringify(value))).toEqual(value)
  })

  it('accepts optional engine, chain and source fields', () => {
    const value = artifact()
    const engine = {
      ...value.engine,
      flavor: 'cli' as const,
      postProcessors: [{ id: 'inkscape', version: '1.4.4' }],
      environment: {
        ...value.engine.environment,
        rendererExecutableSha256: 'f'.repeat(64),
      },
    }
    const chain = { ...value.chain, sheetSvgSha256: '6'.repeat(64) }
    const draft: DrawingArtifact = {
      ...value,
      engine,
      chain,
      geometryContent: {
        ref: 'figure-geometry.json',
        sha256: '7'.repeat(64),
        mediaType: 'application/json',
      },
      digests: {
        ...value.digests,
        environmentDigest: environmentDigest(engine),
        artifactDigest: '',
      },
    }
    const complete: DrawingArtifact = {
      ...draft,
      digests: { ...draft.digests, artifactDigest: recomputeDrawingArtifactDigest(draft) },
    }
    const parsed = parseDrawingArtifactJson(JSON.stringify(complete))
    expect(parsed.engine.postProcessors).toEqual([{ id: 'inkscape', version: '1.4.4' }])
    expect(parsed.geometryContent?.ref).toBe('figure-geometry.json')
  })

  it('rejects malformed JSON and non-object values', () => {
    expectCode('{', 'unsupported-shape')
    expectCode('null', 'unsupported-shape')
    expectCode('[]', 'unsupported-shape')
    expectCode('"artifact"', 'unsupported-shape')
  })

  it('rejects an unpublished or missing version', () => {
    expectCode(JSON.stringify({ version: 3 }), 'unknown-version')
    expectCode(JSON.stringify({}), 'unknown-version')
  })

  it.each([
    ['caseId', (value: MutableRecord) => { value['caseId'] = ' ' }],
    ['figureId', (value: MutableRecord) => { value['figureId'] = '' }],
    ['figureNumber', (value: MutableRecord) => { value['figureNumber'] = 0 }],
    ['pdir', (value: MutableRecord) => { value['pdir'] = [] }],
    ['document version', (value: MutableRecord) => {
      (value['pdir'] as MutableRecord)['document'] = { version: 2 }
    }],
    ['document caseId', (value: MutableRecord) => {
      (value['pdir'] as MutableRecord)['document'] = { version: 1, caseId: 'case-2' }
    }],
    ['figures', (value: MutableRecord) => { (value['pdir'] as MutableRecord)['figures'] = {} }],
    ['missing figure', (value: MutableRecord) => {
      (value['pdir'] as MutableRecord)['figures'] = []
    }],
    ['figure number', (value: MutableRecord) => {
      const figures = (value['pdir'] as MutableRecord)['figures'] as MutableRecord[]
      figures[0]!['number'] = 2
    }],
  ])('rejects an invalid %s', (_label, change) => {
    expectCode(mutated(change), 'unsupported-shape')
  })

  it.each([
    ['typeRef', (value: MutableRecord) => { delete value['typeRef'] }],
    ['typeRef.id', (value: MutableRecord) => { (value['typeRef'] as MutableRecord)['id'] = '' }],
    ['typeRef.version', (value: MutableRecord) => { (value['typeRef'] as MutableRecord)['version'] = 0 }],
    ['typeRef.registryVersion', (value: MutableRecord) => { (value['typeRef'] as MutableRecord)['registryVersion'] = -1 }],
    ['typeRef.digest', (value: MutableRecord) => { (value['typeRef'] as MutableRecord)['digest'] = 'short' }],
    ['styleRef', (value: MutableRecord) => { delete value['styleRef'] }],
    ['styleRef.id', (value: MutableRecord) => { (value['styleRef'] as MutableRecord)['id'] = '' }],
    ['styleRef.version', (value: MutableRecord) => { (value['styleRef'] as MutableRecord)['version'] = 0 }],
    ['styleRef.digest', (value: MutableRecord) => { (value['styleRef'] as MutableRecord)['digest'] = 'short' }],
    ['styleRef.chain type', (value: MutableRecord) => { (value['styleRef'] as MutableRecord)['chain'] = {} }],
    ['styleRef.chain entry', (value: MutableRecord) => { (value['styleRef'] as MutableRecord)['chain'] = [1] }],
    ['styleRef.chain id', (value: MutableRecord) => {
      (value['styleRef'] as MutableRecord)['chain'] = [{ id: '', version: 1 }]
    }],
    ['styleRef.chain version', (value: MutableRecord) => {
      (value['styleRef'] as MutableRecord)['chain'] = [{ id: 'cnipa-base', version: 0 }]
    }],
    ['styleRef.overrides type', (value: MutableRecord) => { (value['styleRef'] as MutableRecord)['overrides'] = {} }],
    ['styleRef.overrides entry', (value: MutableRecord) => { (value['styleRef'] as MutableRecord)['overrides'] = [1] }],
  ])('rejects an invalid %s', (_label, change) => {
    expectCode(mutated(change), 'unsupported-shape')
  })

  it.each([
    ['chain', (value: MutableRecord) => { delete value['chain'] }],
    ['chain.checkedSvgSha256', (value: MutableRecord) => { (value['chain'] as MutableRecord)['checkedSvgSha256'] = 'short' }],
    ['chain.deliveredSvgSha256', (value: MutableRecord) => { (value['chain'] as MutableRecord)['deliveredSvgSha256'] = 'short' }],
    ['chain.sheetSvgSha256', (value: MutableRecord) => { (value['chain'] as MutableRecord)['sheetSvgSha256'] = 'short' }],
    ['chain.rasterSha256', (value: MutableRecord) => { (value['chain'] as MutableRecord)['rasterSha256'] = 'short' }],
    ['chain.pdfSha256', (value: MutableRecord) => { (value['chain'] as MutableRecord)['pdfSha256'] = 'short' }],
    ['chain.docxSha256', (value: MutableRecord) => { (value['chain'] as MutableRecord)['docxSha256'] = 'short' }],
    ['chain.deliveryManifestSha256', (value: MutableRecord) => { (value['chain'] as MutableRecord)['deliveryManifestSha256'] = 'short' }],
  ])('rejects an invalid %s', (_label, change) => {
    expectCode(mutated(change), 'unsupported-shape')
  })

  it.each([
    ['engine', (value: MutableRecord) => { delete value['engine'] }],
    ['engine.renderer', (value: MutableRecord) => { (value['engine'] as MutableRecord)['renderer'] = 'browser' }],
    ['engine.flavor', (value: MutableRecord) => { (value['engine'] as MutableRecord)['flavor'] = 'rust' }],
    ['engine.version', (value: MutableRecord) => { (value['engine'] as MutableRecord)['version'] = '' }],
    ['engine.postProcessors type', (value: MutableRecord) => { (value['engine'] as MutableRecord)['postProcessors'] = {} }],
    ['engine.postProcessors entry', (value: MutableRecord) => { (value['engine'] as MutableRecord)['postProcessors'] = [1] }],
    ['engine.postProcessors id', (value: MutableRecord) => {
      (value['engine'] as MutableRecord)['postProcessors'] = [{ id: '', version: '1' }]
    }],
    ['engine.postProcessors version', (value: MutableRecord) => {
      (value['engine'] as MutableRecord)['postProcessors'] = [{ id: 'inkscape', version: '' }]
    }],
    ['engine.environment', (value: MutableRecord) => { (value['engine'] as MutableRecord)['environment'] = [] }],
    ['engine.environment.platform', (value: MutableRecord) => {
      ((value['engine'] as MutableRecord)['environment'] as MutableRecord)['platform'] = ''
    }],
    ['engine.environment.rendererExecutableSha256', (value: MutableRecord) => {
      ((value['engine'] as MutableRecord)['environment'] as MutableRecord)['rendererExecutableSha256'] = 'short'
    }],
    ['engine.environment.fontFiles', (value: MutableRecord) => {
      ((value['engine'] as MutableRecord)['environment'] as MutableRecord)['fontFiles'] = {}
    }],
    ['engine.environment.fontFiles entry', (value: MutableRecord) => {
      ((value['engine'] as MutableRecord)['environment'] as MutableRecord)['fontFiles'] = [1]
    }],
    ['engine.environment.fontFiles family', (value: MutableRecord) => {
      ((value['engine'] as MutableRecord)['environment'] as MutableRecord)['fontFiles'] = [{ family: '', sha256: 'a'.repeat(64) }]
    }],
    ['engine.environment.fontFiles sha256', (value: MutableRecord) => {
      ((value['engine'] as MutableRecord)['environment'] as MutableRecord)['fontFiles'] = [{ family: 'Noto', sha256: 'short' }]
    }],
  ])('rejects an invalid %s', (_label, change) => {
    expectCode(mutated(change), 'unsupported-shape')
  })

  it.each([
    'caseSourceDigest',
    'caseSemanticDigest',
    'figureSourceDigest',
    'configDigest',
    'environmentDigest',
    'artifactDigest',
  ])('rejects an invalid %s digest', (field) => {
    expectCode(mutated((value) => {
      (value['digests'] as MutableRecord)[field] = 'short'
    }), 'unsupported-shape')
  })

  it('rejects a missing digests object and a blank ruleVersion', () => {
    expectCode(mutated((value) => { delete value['digests'] }), 'unsupported-shape')
    expectCode(mutated((value) => {
      (value['digests'] as MutableRecord)['ruleVersion'] = ''
    }), 'unsupported-shape')
  })

  it.each([
    ['supportingEvidence type', (value: MutableRecord) => { value['supportingEvidence'] = {} }],
    ['supportingEvidence entry', (value: MutableRecord) => { value['supportingEvidence'] = [1] }],
    ['supportingEvidence.ref', (value: MutableRecord) => {
      value['supportingEvidence'] = [{ ref: '', sha256: 'a'.repeat(64), mediaType: 'text/plain' }]
    }],
    ['supportingEvidence.sha256', (value: MutableRecord) => {
      value['supportingEvidence'] = [{ ref: 'a.md', sha256: 'short', mediaType: 'text/plain' }]
    }],
    ['supportingEvidence.mediaType', (value: MutableRecord) => {
      value['supportingEvidence'] = [{ ref: 'a.md', sha256: 'a'.repeat(64), mediaType: 'text/html' }]
    }],
    ['geometryContent', (value: MutableRecord) => { value['geometryContent'] = [] }],
    ['geometryContent.ref', (value: MutableRecord) => {
      value['geometryContent'] = { ref: '', sha256: 'a'.repeat(64), mediaType: 'application/json' }
    }],
    ['geometryContent.sha256', (value: MutableRecord) => {
      value['geometryContent'] = { ref: 'g.json', sha256: 'short', mediaType: 'application/json' }
    }],
    ['geometryContent.mediaType', (value: MutableRecord) => {
      value['geometryContent'] = { ref: 'g.json', sha256: 'a'.repeat(64), mediaType: 'text/html' }
    }],
  ])('rejects an invalid %s', (_label, change) => {
    expectCode(mutated(change), 'unsupported-shape')
  })

  it('accepts every published source media type', () => {
    for (const mediaType of SOURCE_MEDIA_TYPES) {
      expect(() => parseDrawingArtifactJson(mutated((record) => {
        record['supportingEvidence'] = [{ ref: 'a.md', sha256: 'a'.repeat(64), mediaType }]
      }))).not.toThrow()
    }
  })

  it('rejects a tampered environmentDigest and artifactDigest', () => {
    expectCode(mutated((value) => {
      (value['digests'] as MutableRecord)['environmentDigest'] = '9'.repeat(64)
    }), 'digest-mismatch')
    expectCode(mutated((value) => {
      (value['digests'] as MutableRecord)['artifactDigest'] = '9'.repeat(64)
    }), 'digest-mismatch')
  })
})
