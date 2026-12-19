import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sha256Hex, type CaseId, type FigureId } from '@deepseek-ai/dsh-patent-core'
import { putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { buildLegacyDrawingArtifact, serializeLegacyArtifact } from '../src/figure/artifact.ts'
import { buildFigureAcceptanceFile } from '../src/figure/acceptance.ts'
import { createFigureCapabilityProviders } from '../src/figure/capabilities.ts'
import { checkFigureRendering } from '../src/figure/render-check.ts'

const hex = (value: string): string => value.repeat(64)

function svg(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="30mm" viewBox="0 0 60 30">
  <rect x="1" y="1" width="58" height="28" fill="none" stroke="#000" stroke-width="0.35"/>
  ${body}
</svg>`
}

describe('figure capability case-check verification', () => {
  it('marks legacy basic figures without structured marks as unassessed instead of failed', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-capabilities-'))
    try {
      const svgText = svg('<text x="10" y="15" font-size="5">1</text>')
      const inputText = JSON.stringify({ svg: svgText, numerals: [] })
      writeFileSync(join(caseDir, 'figure-input.json'), inputText)
      const artifact = buildLegacyDrawingArtifact({
        caseId: caseDir as CaseId,
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        inputContent: {
          ref: 'figure-input.json',
          sha256: sha256Hex(inputText),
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
      await putContentAddressed(caseDir, 'drawing_artifact', serializeLegacyArtifact(artifact).text)
      const acceptance = buildFigureAcceptanceFile({
        artifact,
        renderReport: checkFigureRendering(svgText),
        generatedBy: { tool: 'verify_patent_figure', version: '1' },
      })
      const stored = await putContentAddressed(caseDir, 'figure_acceptance', JSON.stringify(acceptance))
      const providers = createFigureCapabilityProviders({ trustedIssuers: ['host'] })
      if (providers.caseChecks === undefined) throw new Error('caseChecks provider missing')

      const withoutClaims = await providers.caseChecks.verify({
        caseDir,
        acceptanceRef: stored.ref,
        acceptance,
      })
      expect(withoutClaims.checks.claimReferenceCheck.status).toBe('not_assessed')
      expect(withoutClaims.consistent).toBe(true)
      expect(withoutClaims.issues).toEqual([])
      const withoutClaimsIssue = withoutClaims.checks.setConsistency.assessmentIssues
        .find(issue => issue.figureNumber === 1)
      expect(withoutClaimsIssue?.message).toContain('legacy v1 制品')

      const withClaims = await providers.caseChecks.verify({
        caseDir,
        acceptanceRef: stored.ref,
        acceptance,
        claims: ['1. 一种装置，其特征在于，包括壳体（1）。'],
      })
      expect(withClaims.checks.claimReferenceCheck.status).toBe('not_assessed')
      expect(withClaims.checks.claimReferenceCheck.findings).toEqual([])
      const withClaimsIssue = withClaims.checks.claimReferenceCheck.assessmentIssues
        .find(issue => issue.figureNumber === 1)
      expect(withClaimsIssue?.message).toContain('legacy v1 制品')
      expect(withClaims.issues).toEqual([])
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})
