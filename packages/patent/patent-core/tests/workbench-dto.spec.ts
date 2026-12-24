import { describe, expect, it } from 'vitest'
import {
  WORKBENCH_DTO_V1,
  WORKBENCH_DTO_V2,
} from '../src/workbench/version.ts'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CaseSummary,
  FigureCaseSnapshot,
  FigureIssue,
} from '../src/workbench/dto.ts'

/** 工作台 DTO 版本冻结与只读/受限补丁契约。 */

const caseId = 'case-1' as never
const figureId = 'fig-1' as never

describe('workbench DTO versions', () => {
  it('freezes the contract version to 1', () => {
    expect(WORKBENCH_DTO_V1).toBe(1)
    expect(WORKBENCH_DTO_V2).toBe(2)
  })

  it('carries case, figure, PDIR, check, issue and capability data without file paths', () => {
    const issue: FigureIssue = {
      version: WORKBENCH_DTO_V2,
      check: 'label-clearance',
      severity: 'blocking',
      status: 'failed',
      message: '标号 1 与轮廓重叠',
      measured: { value: 0.2, unit: 'mm' },
      ruleSource: { ruleId: 'label-clearance', version: '1', citation: '审查指南第一部分第一章 4.3' },
      location: { figureNumber: 1, figureId, componentId: 'shell' as never, numeral: '1', specParagraph: '具体实施方式#2' },
      locatable: true,
      suggestion: '将标号 1 移出轮廓',
      evidenceRefs: ['figure_review@' + 'a'.repeat(64)],
    }
    const summary: CaseSummary = {
      version: WORKBENCH_DTO_V2,
      caseId,
      title: '弹簧限位装置',
      applicationType: 'utility_model',
      figureNumbers: [1, 2],
      abstractFigureNumber: 2,
      currentVersions: [{
        figureNumber: 1,
        figureId,
        artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
        artifactDigest: 'c'.repeat(64),
        evidenceGrade: 'pdir',
      }],
      capabilities: [{ name: 'read-only', available: true }],
      limitations: ['缩印预览仅作视觉辅助'],
    }
    const snapshot = {
      version: WORKBENCH_DTO_V2,
      caseId,
      figureId,
      figureNumber: 1,
      artifactRef: summary.currentVersions[0]!.artifactRef,
      artifactDigest: summary.currentVersions[0]!.artifactDigest,
      evidenceGrade: 'pdir',
      abstractFigure: false,
      pdir: {
        semantic: { document: { caseId }, figures: [] } as never,
        semanticDigest: 'd'.repeat(64),
        sourceDigest: 'e'.repeat(64),
        figureSourceDigest: 'f'.repeat(64),
      },
      svgSha256: '1'.repeat(64),
      checkedSvgSha256: '1'.repeat(64),
      media: { kind: 'svg', mediaType: 'image/svg+xml', sha256: '1'.repeat(64) },
      checks: { renderCheck: { status: 'passed', findings: [], assessmentIssues: [], summary: 'ok' } } as never,
      issues: [issue],
      sourceDigests: [{ role: 'svg', mediaType: 'image/svg+xml', sha256: '1'.repeat(64), present: true }],
      capabilities: summary.capabilities,
    } satisfies FigureCaseSnapshot
    expect(snapshot.issues[0]?.measured).toEqual({ value: 0.2, unit: 'mm' })
    expect('geometry' in snapshot.pdir).toBe(false)
  })

  it('binds patch requests to the previous artifact and returns structured results', () => {
    const request: AnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'request-1',
      caseId,
      figureId,
      artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
      artifactDigest: 'c'.repeat(64),
      svgSha256: '1'.repeat(64),
      patch: {
        version: 1,
        artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
        artifactDigest: 'c'.repeat(64),
        ops: [{ op: 'relabel', componentId: 'shell' as never, name: '外壳' }],
        unresolved: [],
      },
    }
    const result: AnnotationPatchResult = {
      version: WORKBENCH_DTO_V2,
      requestId: request.requestId,
      status: 'awaiting-approval',
      artifactRef: `drawing_artifact@${'9'.repeat(64)}`,
      artifactDigest: '8'.repeat(64),
      approvalRequired: true,
      invalidatesApproval: true,
    }
    expect(result.status).toBe('awaiting-approval')
    expect(result.invalidatesApproval).toBe(true)
  })
})
