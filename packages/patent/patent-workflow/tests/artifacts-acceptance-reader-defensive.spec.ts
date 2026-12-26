import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FigureAcceptanceFile } from '@deepseek-ai/dsh-patent-core'
import { createAcceptanceArtifactReader } from '../src/artifacts/acceptance-reader.ts'
import { putArtifact } from '../src/artifacts/store.ts'

/**
 * Exercise acceptance selection guards that a parsed file normally cannot reach.
 * The parser checks the summary-to-record mapping, so the test supplies a
 * structurally minimal file through a test-only parser override.
 */
function isAcceptanceFixture(
  value: unknown,
): value is FigureAcceptanceFile & { readonly acceptanceFixture: unknown } {
  return typeof value === 'object' && value !== null && 'acceptanceFixture' in value
}

vi.mock('@deepseek-ai/dsh-patent-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-patent-core')>()
  return {
    ...actual,
    parseFigureAcceptanceJson: (text: string) => {
      const parsed: unknown = JSON.parse(text)
      if (isAcceptanceFixture(parsed)) return parsed
      return actual.parseFigureAcceptanceJson(text)
    },
  }
})

function acceptanceFixture(overrides: {
  readonly figures: readonly { readonly recordDigest: string }[]
  readonly caseFigures: readonly { readonly figureNumber: number; readonly recordDigest: string }[]
}): Record<string, unknown> {
  return {
    acceptanceFixture: true,
    version: 1,
    recordDigest: '0'.repeat(64),
    generatedBy: { tool: 'fixture', version: '1' },
    figures: overrides.figures.map(record => ({ ...record, version: 1, scope: 'figure' })),
    case: {
      version: 1,
      scope: 'case',
      caseId: 'case-1',
      figures: overrides.caseFigures.map(entry => ({
        ...entry,
        artifactDigest: '1'.repeat(64),
      })),
      checks: {
        setConsistency: { status: 'not_assessed', findings: [], assessmentIssues: [], summary: '未评估' },
        claimReferenceCheck: { status: 'not_assessed', findings: [], assessmentIssues: [], summary: '未评估' },
        claimRelationCheck: { status: 'not_assessed', findings: [], assessmentIssues: [], summary: '未评估' },
      },
      summary: '草稿',
    },
  }
}

describe('acceptance selection defensive guards', () => {
  it('rejects a summary entry whose record digest is absent from the figure records', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-guard-'))
    try {
      const acceptanceRef = (await putArtifact(caseDir, {
        name: 'figure_acceptance',
        text: JSON.stringify(acceptanceFixture({
          figures: [{ recordDigest: 'a'.repeat(64) }],
          caseFigures: [{ figureNumber: 1, recordDigest: 'b'.repeat(64) }],
        })),
        stageId: 'verify_patent_figure',
        manifestId: 'patent_figure',
        runId: 'guard-missing-record',
      })).ref
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef,
        figureNumber: 1,
      })).rejects.toMatchObject({
        code: 'reference-mismatch',
        message: '图 1 的 recordDigest 在验收记录中找不到对应项',
      })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a single figure record that is not registered in the case summary', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-guard-'))
    try {
      const acceptanceRef = (await putArtifact(caseDir, {
        name: 'figure_acceptance',
        text: JSON.stringify(acceptanceFixture({
          figures: [{ recordDigest: 'a'.repeat(64) }],
          caseFigures: [],
        })),
        stageId: 'verify_patent_figure',
        manifestId: 'patent_figure',
        runId: 'guard-unregistered',
      })).ref
      await expect(createAcceptanceArtifactReader().read({
        caseDir,
        acceptanceRef,
      })).rejects.toMatchObject({
        code: 'reference-mismatch',
        message: '验收记录未在案件汇总中登记',
      })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})
