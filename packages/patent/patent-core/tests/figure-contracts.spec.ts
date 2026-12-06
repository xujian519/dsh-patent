import { describe, expect, it } from 'vitest'
import {
  FigureArtifactError,
  isDrawingArtifactV2,
  isLegacyDrawingArtifact,
  readDrawingArtifactVersion,
} from '../src/figure/artifact.ts'
import type {
  DrawingArtifact,
  LegacyDrawingArtifact,
  VersionedDrawingArtifact,
} from '../src/figure/artifact.ts'
import {
  FigureAcceptanceError,
  readFigureAcceptanceVersion,
} from '../src/figure/acceptance.ts'
import type {
  FigureAcceptanceFile,
  FigureAcceptanceRecord,
  FigureChecks,
} from '../src/figure/acceptance.ts'
import { FigureCapabilityError } from '../src/figure/verification.ts'
import type {
  AcceptanceArtifactReader,
  FigureCapabilityProviders,
} from '../src/figure/verification.ts'
import type { CaseId, FigureId, PdirSemantic } from '../src/figure/pdir.ts'

/** 版本分派与三项能力 seam 的类型级可用性。 */

const sourceRef = { ref: 'artifact://x', sha256: 'a'.repeat(64), mediaType: 'application/json' } as const

const valueUnassessed: FigureChecks['renderCheck'] = {
  status: 'not_assessed',
  findings: [],
  assessmentIssues: [],
  summary: '未评估',
}

const checks: FigureChecks = {
  renderCheck: valueUnassessed,
  annotationCheck: valueUnassessed,
  analysisComparison: valueUnassessed,
  reproducibilityCheck: valueUnassessed,
  evidenceCheck: { ...valueUnassessed, objects: [] },
}

const legacy: LegacyDrawingArtifact = {
  version: 1,
  caseId: 'case-1' as CaseId,
  figureId: 'fig-1' as FigureId,
  figureNumber: 1,
  inputContent: sourceRef,
  supportingEvidence: [],
  typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
  styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
  engine: { renderer: 'freecad-techdraw', version: '1.1.3', environment: { fontFiles: [], platform: 'darwin' } },
  digests: {
    figureSourceDigest: 'd'.repeat(64),
    configDigest: 'e'.repeat(64),
    environmentDigest: 'f'.repeat(64),
    artifactDigest: '0'.repeat(64),
    ruleVersion: '1',
    legacySemanticDigest: '1'.repeat(64),
  },
  chain: { checkedSvgSha256: '2'.repeat(64), deliveredSvgSha256: '3'.repeat(64) },
}

const pdir: PdirSemantic = {
  document: {
    version: 1,
    caseId: 'case-1' as CaseId,
    applicationType: 'invention',
    components: [],
    relations: [],
    sources: [],
  },
  figures: [],
}

const v2: DrawingArtifact = {
  ...legacy,
  version: 2,
  pdir,
  geometryContent: sourceRef,
  digests: {
    caseSourceDigest: '4'.repeat(64),
    caseSemanticDigest: '5'.repeat(64),
    figureSourceDigest: 'd'.repeat(64),
    configDigest: 'e'.repeat(64),
    environmentDigest: 'f'.repeat(64),
    artifactDigest: '0'.repeat(64),
    ruleVersion: '1',
  },
}

const record: FigureAcceptanceRecord = {
  version: 1,
  scope: 'figure',
  recordDigest: '6'.repeat(64),
  generatedBy: { tool: 'verify_patent_figure', version: '0.2.3' },
  artifactRef: `drawing_artifact@${'7'.repeat(64)}`,
  artifactDigest: '0'.repeat(64),
  checks,
  manualReview: { status: 'pending' },
}

const acceptance: FigureAcceptanceFile = {
  version: 1,
  recordDigest: '8'.repeat(64),
  generatedBy: { tool: 'verify_patent_figure', version: '0.2.3' },
  figures: [record],
  case: {
    version: 1,
    scope: 'case',
    caseId: 'case-1' as CaseId,
    figures: [{ figureNumber: 1, artifactDigest: '0'.repeat(64), recordDigest: record.recordDigest }],
    checks: { setConsistency: valueUnassessed, claimReferenceCheck: valueUnassessed, claimRelationCheck: valueUnassessed },
    summary: '草稿',
  },
}

describe('artifact version dispatch', () => {
  it('accepts published versions and narrows by version', () => {
    expect(readDrawingArtifactVersion(legacy)).toBe(1)
    expect(readDrawingArtifactVersion(v2)).toBe(2)
    expect(isLegacyDrawingArtifact(legacy)).toBe(true)
    expect(isDrawingArtifactV2(v2)).toBe(true)
    const versioned: VersionedDrawingArtifact = v2
    expect(isDrawingArtifactV2(versioned)).toBe(true)
  })

  it('rejects unknown versions instead of guessing', () => {
    for (const value of [{ version: 3 }, { version: '2' }, {}]) {
      expect(() => readDrawingArtifactVersion(value)).toThrow(FigureArtifactError)
      expect(() => readDrawingArtifactVersion(value)).toThrow(/不支持的附图 artifact 版本/)
    }
  })
})

describe('acceptance version dispatch', () => {
  it('accepts version 1 and rejects unknown versions', () => {
    expect(readFigureAcceptanceVersion(acceptance)).toBe(1)
    expect(() => readFigureAcceptanceVersion({ version: 2 })).toThrow(FigureAcceptanceError)
  })
})

describe('capability seam', () => {
  it('three providers satisfy the injected bundle', async () => {
    const artifacts: AcceptanceArtifactReader = {
      async read() {
        return {
          acceptanceRef: `figure_acceptance@${'9'.repeat(64)}`,
          acceptance,
          record,
          artifactRef: record.artifactRef,
          artifact: legacy,
        }
      },
    }
    const providers: FigureCapabilityProviders = {
      artifacts,
      verification: {
        async verify(request) {
          expect(request.record).toBe(record)
          return { checks, consistent: true, issues: [] }
        },
      },
      approvals: {
        async verify() {
          return { receiptRef: `figure_review@${'9'.repeat(64)}`, issuer: 'host', decision: 'approved' }
        },
      },
    }
    const read = await providers.artifacts.read({ caseDir: '/tmp/case', acceptanceRef: record.artifactRef })
    const result = await providers.verification.verify({ caseDir: '/tmp/case', artifact: read.artifact, record: read.record })
    expect(result.consistent).toBe(true)
    await expect(providers.approvals.verify({
      caseDir: '/tmp/case',
      receiptRef: `figure_review@${'9'.repeat(64)}`,
      caseId: 'case-1' as CaseId,
      expected: { scope: 'figure-semantic', semanticDigest: 'a'.repeat(64) },
    })).resolves.toMatchObject({ decision: 'approved' })
  })

  it('exposes a stable error code for setup_required', () => {
    const error = new FigureCapabilityError('provider-unavailable', '缺少 FigureVerification')
    expect(error.code).toBe('provider-unavailable')
  })
})
