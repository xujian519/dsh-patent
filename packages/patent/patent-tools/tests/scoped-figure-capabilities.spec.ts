import { describe, expect, it } from 'vitest'
import { sha256Hex, type CaseId, type FigureId } from '@deepseek-ai/dsh-patent-core'
import { serializeLegacyArtifact } from '../src/figure/artifact.ts'
import { buildLegacyDrawingArtifact } from '../src/figure/artifact.ts'
import { buildFigureAcceptanceFile, buildFigureFormChecks } from '../src/figure/acceptance.ts'
import { createScopedFigureCapabilityProviders } from '../src/figure/capabilities.ts'
import { checkFigureRendering } from '../src/figure/render-check.ts'
import { createMemoryFigurePort } from './managed-scope-fixture.ts'

const hex = (value: string): string => value.repeat(64)
const encoder = new TextEncoder()

function svg(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="30mm" viewBox="0 0 60 30">
  <rect x="1" y="1" width="58" height="28" fill="none" stroke="#000" stroke-width="0.35"/>
  ${body}
</svg>`
}

async function seed() {
  const port = createMemoryFigurePort()
  const scope = port.scopeFor({ action: 'filing.review' })
  const svgText = svg('<text x="10" y="15" font-size="5">1</text>')
  const inputText = JSON.stringify({ svg: svgText, numerals: [] })
  const inputSha = sha256Hex(inputText)
  port.objectBytes.set(`sha256:${inputSha}`, encoder.encode(inputText))
  const artifact = buildLegacyDrawingArtifact({
    caseId: 'case_managed' as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: 1,
    inputContent: {
      ref: 'figure-input.json',
      sha256: inputSha,
      mediaType: 'application/json',
    },
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: hex('b') },
    styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    figureSourceDigest: sha256Hex(svgText),
    configDigest: hex('e'),
    ruleVersion: '1',
    checkedSvgSha256: sha256Hex(svgText),
    deliveredSvgSha256: sha256Hex(svgText),
  })
  const storedArtifact = await scope.artifacts.putContentAddressed(
    'drawing_artifact',
    serializeLegacyArtifact(artifact).text,
  )
  const acceptance = buildFigureAcceptanceFile({
    artifact,
    renderReport: checkFigureRendering(svgText),
    formChecks: buildFigureFormChecks([], false),
    generatedBy: { tool: 'verify_patent_figure', version: '1' },
  })
  const storedAcceptance = await scope.artifacts.putContentAddressed(
    'figure_acceptance',
    JSON.stringify(acceptance),
  )
  return { port, scope, artifact, acceptance, storedArtifact, storedAcceptance }
}

describe('scoped figure capability providers', () => {
  it('reads acceptance, verification, case checks, and preflight facts only through the case scope', async () => {
    const { scope, artifact, storedArtifact, storedAcceptance } = await seed()
    const providers = createScopedFigureCapabilityProviders(scope, { trustedIssuers: ['host'] })
    expect(Object.keys(providers).sort()).toEqual([
      'approvals',
      'artifacts',
      'caseChecks',
      'deliveries',
      'filingPreflight',
      'filingReview',
      'verification',
    ])

    const read = await providers.artifacts.read({
      caseDir: '/nonexistent-legacy-case',
      acceptanceRef: storedAcceptance.ref,
    })
    expect(read.artifact).toEqual(artifact)
    expect(read.acceptanceRef).toBe(storedAcceptance.ref)

    const verified = await providers.verification.verify({
      caseDir: '/nonexistent-legacy-case',
      artifact: read.artifact,
      record: read.record,
    })
    expect(verified.consistent).toBe(true)

    const checks = await providers.caseChecks?.verify({
      caseDir: '/nonexistent-legacy-case',
      acceptanceRef: storedAcceptance.ref,
    })
    expect(checks).toMatchObject({ consistent: true, issues: [] })
    expect(checks?.checks.claimReferenceCheck.status).toBe('not_assessed')

    const preflight = await providers.filingPreflight?.resolveFigureInputs({
      caseDir: '/nonexistent-legacy-case',
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef: storedArtifact.ref,
        artifactDigest: artifact.digests.artifactDigest,
      }],
    })
    expect(preflight?.missing?.[0]?.reason).toContain('legacy v1')
  })

  it('defers delivery candidate registration for an enclosing managed filing operation', async () => {
    const { port, scope, artifact } = await seed()
    const providers = createScopedFigureCapabilityProviders(scope, { trustedIssuers: ['host'] })
    if (providers.deliveries === undefined) throw new Error('deliveries provider missing')
    const recorded = await providers.deliveries.record({
      caseDir: '/nonexistent-legacy-case',
      artifact,
      docxSha256: 'd'.repeat(64),
      manifestText: '{"version":1}\n',
    })
    expect(port.candidateCalls).toHaveLength(0)
    const stored = await scope.artifacts.getArtifact(recorded.artifactRef)
    expect(stored.text).toContain('"docxSha256":"' + 'd'.repeat(64) + '"')
  })

  it('reports an unreadable managed legacy input without reading from caseDir', async () => {
    const { port, scope, artifact, acceptance } = await seed()
    for (const key of [...port.objectBytes.keys()]) port.objectBytes.delete(key)
    const providers = createScopedFigureCapabilityProviders(scope, { trustedIssuers: ['host'] })
    expect(acceptance.figures).toHaveLength(1)
    await expect(providers.verification.verify({
      caseDir: '/nonexistent-legacy-case',
      artifact,
      record: acceptance.figures[0] as NonNullable<typeof acceptance.figures[0]>,
    })).rejects.toMatchObject({ code: 'artifact-unreadable' })
  })
})
