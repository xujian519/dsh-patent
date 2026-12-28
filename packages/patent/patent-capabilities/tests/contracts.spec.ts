import { describe, expect, it } from 'vitest'
import {
  PATENT_FIGURE_CAPABILITIES_SERVICE,
  PATENT_FILING_MANAGED_SERVICE,
  readFilingDraftArguments,
} from '../src/index.ts'

describe('patent capability contracts', () => {
  it('publishes the stable service keys shared by filing and tools', () => {
    expect(PATENT_FILING_MANAGED_SERVICE).toBe('patentFilingManaged')
    expect(PATENT_FIGURE_CAPABILITIES_SERVICE).toBe('patentFigureCapabilities')
  })

  it('reads shared filing identifiers while preserving invalid-field presence', () => {
    expect(readFilingDraftArguments(null)).toBeUndefined()
    expect(readFilingDraftArguments({
      caseId: 'matter_0123456789abcdef0123456789abcdef',
      draft_resource_id: 'resource_1',
      draft_revision_id: 'revision_1',
    })).toEqual({
      caseId: 'matter_0123456789abcdef0123456789abcdef',
      resourceId: 'resource_1',
      revisionId: 'revision_1',
      hasResourceId: true,
      hasRevisionId: true,
    })
    expect(readFilingDraftArguments({
      draft_resource_id: ' ',
      draft_revision_id: undefined,
    })).toEqual({
      caseId: undefined,
      resourceId: undefined,
      revisionId: undefined,
      hasResourceId: true,
      hasRevisionId: false,
    })
  })
})
