import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Digest } from '@deepseek-ai/dsh-patent-case'
import { validateAdoptionScanResult } from '../src/index.ts'
import type {
  AdoptionCandidatePreview,
  AdoptionContentRoleCounts,
  AdoptionExclusionBreakdown,
  AdoptionPreviewId,
  AdoptionProjectHint,
  AdoptionScanResult,
  AdoptionSpaceSummary,
  AdoptionUnassignedPreview,
} from '../src/types.ts'

function zeroRoles(): AdoptionContentRoleCounts {
  return {
    'received-original': { files: 0, bytes: 0 },
    draft: { files: 0, bytes: 0 },
    analysis: { files: 0, bytes: 0 },
    figure: { files: 0, bytes: 0 },
    'workflow-record': { files: 0, bytes: 0 },
    unknown: { files: 0, bytes: 0 },
  }
}

function zeroReasons(): AdoptionExclusionBreakdown {
  return {
    hidden: { directories: 0, files: 0, bytes: 0 },
    'program-environment': { directories: 0, files: 0, bytes: 0 },
    cache: { directories: 0, files: 0, bytes: 0 },
    'active-case-package': { directories: 0, files: 0, bytes: 0 },
    backup: { directories: 0, files: 0, bytes: 0 },
    temporary: { directories: 0, files: 0, bytes: 0 },
    'system-file': { directories: 0, files: 0, bytes: 0 },
    symlink: { directories: 0, files: 0, bytes: 0 },
    unreadable: { directories: 0, files: 0, bytes: 0 },
  }
}

const candidateId = brandString<AdoptionPreviewId>('preview_0123456789abcdef')
const projectId = brandString<AdoptionPreviewId>('preview_fedcba9876543210')
const fingerprint = brandString<Digest>(`sha256:${'a'.repeat(64)}`)

function projectHint(overrides: Partial<AdoptionProjectHint> = {}): AdoptionProjectHint {
  return {
    previewId: projectId,
    kind: 'shared',
    files: 2,
    bytes: 20,
    contentRoles: zeroRoles(),
    requiresUserConfirmation: true,
    ...overrides,
  }
}

function candidate(overrides: Partial<AdoptionCandidatePreview> = {}): AdoptionCandidatePreview {
  return {
    previewId: candidateId,
    fingerprint,
    matterId: null,
    areaKind: 'generic',
    files: 2,
    bytes: 20,
    uniqueFiles: 1,
    uniqueBytes: 10,
    duplicateFiles: 1,
    duplicateBytes: 10,
    contentRoles: zeroRoles(),
    projectHints: [projectHint()],
    childCandidateIds: [],
    matterLog: { logs: 0, bytes: 0, structuredEntries: 0, legacyEntries: 0, unparsedLines: 0, unreadable: false },
    artifactRefs: { total: 1, found: 1, missing: 0 },
    supersedeRefs: { total: 1, found: 0, missing: 1 },
    hasWorkbenchManifest: false,
    workflowRunFiles: 0,
    legacyArtifactIndex: { files: 0, entries: 0, malformed: 0 },
    requiresUserConfirmation: true,
    ...overrides,
  }
}

function unassigned(overrides: Partial<AdoptionUnassignedPreview> = {}): AdoptionUnassignedPreview {
  return {
    files: 1,
    bytes: 5,
    uniqueFiles: 1,
    uniqueBytes: 5,
    duplicateFiles: 0,
    duplicateBytes: 0,
    contentRoles: zeroRoles(),
    requiresUserConfirmation: true,
    ...overrides,
  }
}

function space(overrides: Partial<AdoptionSpaceSummary> = {}): AdoptionSpaceSummary {
  return {
    includedFiles: 3,
    includedBytes: 25,
    estimatedObjectFiles: 2,
    estimatedObjectBytes: 15,
    workspaceUniqueBytes: 12,
    crossCaseDuplicateBytes: 3,
    duplicateFiles: 1,
    duplicateBytes: 10,
    ...overrides,
  }
}

function validReport(overrides: Partial<AdoptionScanResult> = {}): AdoptionScanResult {
  const reasons: AdoptionExclusionBreakdown = {
    ...zeroReasons(),
    hidden: { directories: 1, files: 2, bytes: 3 },
  }
  return {
    scannerVersion: 1,
    scannedRoots: 1,
    candidateCount: 1,
    preview: [candidate()],
    unassigned: unassigned(),
    space: space(),
    exclusions: { directories: 1, files: 2, bytes: 3, reasons },
    validation: { passed: true, failures: [] },
    ...overrides,
  }
}

describe('adoption report validation', () => {
  it('accepts a reconciled report, an empty report, and a zero-file candidate with no project hints', () => {
    expect(validateAdoptionScanResult(validReport())).toEqual({ passed: true, failures: [] })
    const empty = validReport({
      candidateCount: 0,
      preview: [],
      unassigned: unassigned({ files: 0, bytes: 0, uniqueFiles: 0, uniqueBytes: 0 }),
      space: space({
        includedFiles: 0,
        includedBytes: 0,
        estimatedObjectFiles: 0,
        estimatedObjectBytes: 0,
        workspaceUniqueBytes: 0,
        crossCaseDuplicateBytes: 0,
        duplicateFiles: 0,
        duplicateBytes: 0,
      }),
      exclusions: { directories: 0, files: 0, bytes: 0, reasons: zeroReasons() },
    })
    expect(validateAdoptionScanResult(empty)).toEqual({ passed: true, failures: [] })
    const zeroCandidate = validReport({
      preview: [candidate({ files: 0, bytes: 0, uniqueFiles: 0, uniqueBytes: 0, duplicateFiles: 0, duplicateBytes: 0, projectHints: [] })],
      unassigned: unassigned({ files: 0, bytes: 0, uniqueFiles: 0, uniqueBytes: 0 }),
      space: space({
        includedFiles: 0,
        includedBytes: 0,
        estimatedObjectFiles: 0,
        estimatedObjectBytes: 0,
        workspaceUniqueBytes: 0,
        crossCaseDuplicateBytes: 0,
        duplicateFiles: 0,
        duplicateBytes: 0,
      }),
      exclusions: { directories: 0, files: 0, bytes: 0, reasons: zeroReasons() },
    })
    expect(validateAdoptionScanResult(zeroCandidate)).toEqual({ passed: true, failures: [] })
  })

  it('reports every unreconciled arithmetic branch', () => {
    const base = validReport()
    const cases: Array<[string, AdoptionScanResult]> = [
      ['candidateCount 与 preview 条数不一致', { ...base, candidateCount: 2 }],
      ['文件数未按去重闭合', { ...base, preview: [candidate({ files: 3 })] }],
      ['字节数未按去重闭合', { ...base, preview: [candidate({ bytes: 21 })] }],
      ['项目提示文件数未闭合', { ...base, preview: [candidate({ projectHints: [projectHint({ files: 3 })] })] }],
      ['项目提示字节数未闭合', { ...base, preview: [candidate({ projectHints: [projectHint({ bytes: 21 })] })] }],
      ['产物引用数未闭合', { ...base, preview: [candidate({ artifactRefs: { total: 2, found: 1, missing: 0 } })] }],
      ['取代引用数未闭合', { ...base, preview: [candidate({ supersedeRefs: { total: 2, found: 0, missing: 1 } })] }],
      ['未归属文件数未按去重闭合', { ...base, unassigned: unassigned({ files: 2 }) }],
      ['未归属字节数未按去重闭合', { ...base, unassigned: unassigned({ bytes: 6 }) }],
      ['总数不等于纳入文件数', { ...base, space: space({ includedFiles: 4 }) }],
      ['总数不等于纳入字节数', { ...base, space: space({ includedBytes: 26 }) }],
      ['按案去重文件数未闭合', { ...base, space: space({ estimatedObjectFiles: 3 }) }],
      ['按案去重字节数未闭合', { ...base, space: space({ estimatedObjectBytes: 16 }) }],
      ['重复文件数未闭合', { ...base, space: space({ duplicateFiles: 2 }) }],
      ['重复字节数未闭合', { ...base, space: space({ duplicateBytes: 11 }) }],
      ['跨案重复字节口径未闭合', { ...base, space: space({ crossCaseDuplicateBytes: 4 }) }],
      ['排除目录总数未闭合', { ...base, exclusions: { ...base.exclusions, directories: 2 } }],
      ['排除文件总数未闭合', { ...base, exclusions: { ...base.exclusions, files: 3 } }],
      ['排除字节总数未闭合', { ...base, exclusions: { ...base.exclusions, bytes: 4 } }],
    ]
    for (const [expected, report] of cases) {
      const result = validateAdoptionScanResult(report)
      expect(result.passed, expected).toBe(false)
      expect(result.failures.some(failure => failure.includes(expected)), expected).toBe(true)
    }
  })
})
