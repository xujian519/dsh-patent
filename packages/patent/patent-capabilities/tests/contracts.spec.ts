import { describe, expect, it } from 'vitest'
import {
  PATENT_FIGURE_CAPABILITIES_SERVICE,
  PATENT_FILING_MANAGED_SERVICE,
} from '../src/index.ts'

describe('patent capability contracts', () => {
  it('publishes the stable service keys shared by filing and tools', () => {
    expect(PATENT_FILING_MANAGED_SERVICE).toBe('patentFilingManaged')
    expect(PATENT_FIGURE_CAPABILITIES_SERVICE).toBe('patentFigureCapabilities')
  })
})
