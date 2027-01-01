import { describe, expect, it } from 'vitest'
import type { ClaimChart } from '@deepseek-ai/dsh-patent-core'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { createClaimChartBuildTool } from '../src/tool/claim-chart-build.ts'
import { projectClaimChart } from '../src/tool/internal/claim-chart-schema.ts'

describe('claim chart output schema', () => {
  it('accepts unsafe-range reference defects and reference-range issues', () => {
    const chart = {
      chartId: 'chart-1',
      mode: 'invalidity',
      caseId: 'case-1',
      elements: [],
      claimNos: [1],
      claims: [{
        claimNo: 1,
        claimType: 'dependent',
        refersTo: [],
        referenceDefects: [{ kind: 'unsafe-range', raw: '10000000000000000-10000000000000000' }],
      }],
      targets: [],
      rows: [],
      gaps: [],
      draftNotice: 'draft',
      invalidityConclusion: {
        novelty: [],
        distinguishing: [],
        dependentClaimIssues: [],
        claimRefIssues: [{
          kind: 'reference-range',
          claimNo: 1,
          raw: '10000000000000000-10000000000000000',
          problem: 'unsafe-range',
        }],
      },
    } as ClaimChart
    const tool = createClaimChartBuildTool({})
    expect(validateJsonSchemaValue(tool.output.schema, { chart: projectClaimChart(chart), gap_count: 0 })).toEqual([])
  })
})

describe('claim chart output schema: unassessed claims', () => {
  it('F-PAT-499：accepts explicit unassessed markers on novelty and distinguishing entries', () => {
    const chart = {
      chartId: 'chart-2',
      mode: 'invalidity',
      caseId: 'case-1',
      elements: [],
      claimNos: [1, 2],
      claims: [
        { claimNo: 1, claimType: 'independent', refersTo: [] },
        { claimNo: 2, claimType: 'dependent', refersTo: [1] },
      ],
      targets: [],
      rows: [],
      gaps: [],
      draftNotice: 'draft',
      invalidityConclusion: {
        novelty: [{
          targetId: 'D1',
          claims: [{
            claimNo: 2,
            covered: false,
            missing: [],
            includesReferredClaims: true,
            referredClaimNos: [1],
            unassessed: true,
          }],
        }],
        distinguishing: [{ claimNo: 2, elementIds: [], unassessed: true }],
        dependentClaimIssues: [],
        claimRefIssues: [],
      },
    } as ClaimChart
    const tool = createClaimChartBuildTool({})
    expect(validateJsonSchemaValue(tool.output.schema, { chart: projectClaimChart(chart), gap_count: 0 })).toEqual([])
  })
})
