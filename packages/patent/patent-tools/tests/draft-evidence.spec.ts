import { describe, expect, it } from 'vitest'
import {
  complianceReportFromChecks,
  deriveDraftFigureFacts,
  draftComplianceReport,
  parseDraftFigureFacts,
} from '../src/figure/draft-evidence.ts'
import type { DraftFigureFacts } from '../src/figure/draft-evidence.ts'

/** 草稿图面事实与形式合规重算。 */

const METRICS = {
  pageScale: 1,
  charHeightMm: 3,
  drawingWidthMm: 100,
  drawingHeightMm: 60,
  placedWidthMm: 100,
  placedHeightMm: 60,
}

const VALID_FACTS = {
  version: 1,
  figureNumber: 1,
  typeId: 'mechanical.section',
  applicationType: 'invention',
  numerals: ['1'],
  components: [{ refNumber: '1', name: '壳体' }],
  compliance: {
    minStrokeWidthThresholdMm: 0.1,
    minCharHeightThresholdMm: 2,
    figureCount: 2,
    hasCaption: true,
    metrics: METRICS,
  },
} as const

function parseRejects(value: unknown): void {
  expect(() => parseDraftFigureFacts(value)).toThrow()
}

describe('draft figure facts', () => {
  it('parses valid facts with defaults and optional fields', () => {
    expect(parseDraftFigureFacts({
      ...VALID_FACTS,
      components: [{ refNumber: '1' }],
      compliance: {},
    })).toEqual({
      version: 1,
      figureNumber: 1,
      typeId: 'mechanical.section',
      applicationType: 'invention',
      numerals: ['1'],
      components: [{ refNumber: '1' }],
      compliance: {},
    })
    expect(parseDraftFigureFacts(VALID_FACTS)).toEqual(VALID_FACTS)
  })

  it('rejects every malformed fact field', () => {
    const badCases: unknown[] = [
      null,
      { ...VALID_FACTS, version: 2 },
      { ...VALID_FACTS, figureNumber: '1' },
      { ...VALID_FACTS, figureNumber: 1.5 },
      { ...VALID_FACTS, figureNumber: 0 },
      { ...VALID_FACTS, typeId: 5 },
      { ...VALID_FACTS, typeId: ' ' },
      { ...VALID_FACTS, applicationType: 'design' },
      { ...VALID_FACTS, numerals: 'x' },
      { ...VALID_FACTS, numerals: [1] },
      { ...VALID_FACTS, numerals: [''] },
      { ...VALID_FACTS, components: 'x' },
      { ...VALID_FACTS, components: [null] },
      { ...VALID_FACTS, components: [{ refNumber: 5 }] },
      { ...VALID_FACTS, components: [{ refNumber: ' ' }] },
      { ...VALID_FACTS, components: [{ refNumber: '1', name: 5 }] },
      { ...VALID_FACTS, compliance: null },
      { ...VALID_FACTS, compliance: { minStrokeWidthThresholdMm: 'x' } },
      { ...VALID_FACTS, compliance: { minStrokeWidthThresholdMm: Number.NaN } },
      { ...VALID_FACTS, compliance: { minStrokeWidthThresholdMm: 0 } },
      { ...VALID_FACTS, compliance: { minCharHeightThresholdMm: 'x' } },
      { ...VALID_FACTS, compliance: { minCharHeightThresholdMm: Number.NaN } },
      { ...VALID_FACTS, compliance: { minCharHeightThresholdMm: 0 } },
      { ...VALID_FACTS, compliance: { figureCount: '2' } },
      { ...VALID_FACTS, compliance: { figureCount: 0 } },
      { ...VALID_FACTS, compliance: { figureCount: 1.5 } },
      { ...VALID_FACTS, compliance: { hasCaption: 'yes' } },
      { ...VALID_FACTS, compliance: { metrics: null } },
      { ...VALID_FACTS, compliance: { metrics: { ...METRICS, pageScale: 'x' } } },
      { ...VALID_FACTS, compliance: { metrics: { ...METRICS, pageScale: 0 } } },
      { ...VALID_FACTS, compliance: { metrics: { ...METRICS, pageScale: -1 } } },
      { ...VALID_FACTS, compliance: { metrics: { ...METRICS, charHeightMm: 'x' } } },
      { ...VALID_FACTS, compliance: { metrics: { ...METRICS, charHeightMm: -1 } } },
      { ...VALID_FACTS, compliance: { metrics: { ...METRICS, drawingWidthMm: -1 } } },
      { ...VALID_FACTS, compliance: { metrics: { ...METRICS, drawingHeightMm: -1 } } },
      { ...VALID_FACTS, compliance: { metrics: { ...METRICS, placedWidthMm: -1 } } },
      { ...VALID_FACTS, compliance: { metrics: { ...METRICS, placedHeightMm: -1 } } },
    ]
    for (const value of badCases) parseRejects(value)
    expect(parseDraftFigureFacts({
      ...VALID_FACTS,
      compliance: { metrics: { ...METRICS, charHeightMm: undefined, pageScale: 1 } },
    }).compliance.metrics).not.toHaveProperty('charHeightMm')
  })

  it('derives numerals from entities, sections, circuit, and sequence inputs', () => {
    const facts = deriveDraftFigureFacts({
      figureNumber: 2,
      typeId: 'electrical.circuit',
      applicationType: 'utility_model',
      figureInput: {
        entities: [null, { type: 'text', role: 'numeral', text: '1' }, { type: 'text', role: 'numeral', text: 3 }, { type: 'line', role: 'ink' }],
        sections: { labels: [{ text: '2' }, { text: 'abc' }, null] },
        circuit: { components: [{ label: '3' }, { label: '3' }, null] },
        sequence: { participants: [{ label: '4' }, null] },
      },
      compliance: { ...VALID_FACTS.compliance },
    })
    expect(facts.numerals).toEqual(['1', '2', '3', '4'])
    expect(facts.components).toEqual([
      { refNumber: '1' },
      { refNumber: '2' },
      { refNumber: '3' },
      { refNumber: '4' },
    ])
    expect(facts.compliance.metrics).toEqual(METRICS)
    expect(deriveDraftFigureFacts({
      figureNumber: 1,
      typeId: 'mechanical.section',
      applicationType: 'invention',
      figureInput: {},
    }).compliance).toEqual({})
  })

  it('maps compliance checks to report severity, status, and summary', () => {
    expect(complianceReportFromChecks([]).status).toBe('passed')
    const both = complianceReportFromChecks([
      { id: 'color-policy', severity: 'error', message: '错误' },
      { id: 'char-height', severity: 'warning', message: '提示' },
    ])
    expect(both.status).toBe('failed')
    expect(both.summary).toContain('阻断项')
    expect(both.summary).toContain('提示')

    const blocking = complianceReportFromChecks([{ id: 'color-policy', severity: 'error', message: '错误' }])
    expect(blocking.status).toBe('failed')
    expect(blocking.summary).toBe('形式合规有 1 条阻断项。')

    const manualAdvisory = complianceReportFromChecks([
      { id: 'char-height', severity: 'info', notAssessed: true, message: '待确认' },
      { id: 'stroke-width', severity: 'warning', message: '提示' },
    ])
    expect(manualAdvisory.status).toBe('not_assessed')
    expect(manualAdvisory.summary).toContain('待人工确认')
    expect(manualAdvisory.summary).toContain('提示')
    expect(manualAdvisory.assessmentIssues).toEqual([{ code: 'not-assessed', check: 'char-height', message: '待确认' }])

    const manual = complianceReportFromChecks([{ id: 'char-height', severity: 'info', notAssessed: true, message: '待确认' }])
    expect(manual.status).toBe('not_assessed')
    expect(manual.summary).toBe('形式合规有 1 项待人工确认。')

    const advisory = complianceReportFromChecks([
      { id: 'stroke-width', severity: 'warning', message: '提示' },
      { id: 'char-height', severity: 'info', message: '信息' },
    ])
    expect(advisory.status).toBe('passed')
    expect(advisory.summary).toBe('形式合规无阻断项，2 条提示。')
  })

  it('recomputes compliance with defaults and with saved metrics and thresholds', () => {
    const plain = '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="160mm" viewBox="0 0 120 160"></svg>'
    const stroked = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="160mm" viewBox="0 0 120 160">',
      '<rect x="10" y="10" width="20" height="20" fill="none" stroke="#000000" stroke-width="0.1"/>',
      '</svg>',
    ].join('')
    const minimal: DraftFigureFacts = {
      version: 1,
      figureNumber: 1,
      typeId: 'mechanical.section',
      applicationType: 'invention',
      numerals: [],
      components: [],
      compliance: {},
    }
    const defaultReport = draftComplianceReport({ svg: plain, facts: minimal, office: 'cnipa' })
    expect(defaultReport.status).toBe('passed')
    const dimensionless = draftComplianceReport({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>',
      facts: minimal,
      office: 'cnipa',
    })
    expect(dimensionless.status).toBe('passed')

    const saved: DraftFigureFacts = {
      ...minimal,
      figureNumber: 2,
      compliance: {
        figureCount: 2,
        hasCaption: false,
        metrics: { ...METRICS, charHeightMm: 1 },
        minStrokeWidthThresholdMm: 0.5,
        minCharHeightThresholdMm: 2,
      },
    }
    const savedReport = draftComplianceReport({ svg: stroked, facts: saved, office: 'cnipa' })
    const checks = savedReport.findings.map(finding => finding.check)
    expect(checks).toContain('caption-missing')
    expect(checks).toContain('char-height')
    expect(checks).toContain('stroke-width')
    expect(savedReport.status).toBe('passed')

    const unmeasured: DraftFigureFacts = {
      ...minimal,
      compliance: {
        metrics: { pageScale: 1, drawingWidthMm: 100, drawingHeightMm: 60, placedWidthMm: 100, placedHeightMm: 60 },
        minCharHeightThresholdMm: 2,
        minStrokeWidthThresholdMm: 0.5,
      },
    }
    const unmeasuredReport = draftComplianceReport({ svg: stroked, facts: unmeasured, office: 'cnipa' })
    expect(unmeasuredReport.status).toBe('not_assessed')
    expect(unmeasuredReport.findings.map(finding => finding.check)).toEqual(
      expect.arrayContaining(['char-height', 'stroke-width']),
    )

    const pctAwaitingHeight = draftComplianceReport({ svg: plain, facts: minimal, office: 'pct' })
    expect(pctAwaitingHeight.assessmentIssues.map(issue => issue.check)).toContain('char-height')
    const pctMeasured = draftComplianceReport({
      svg: plain,
      facts: { ...minimal, compliance: { metrics: { ...METRICS, charHeightMm: 5 } } },
      office: 'pct',
    })
    expect(pctMeasured.status).toBe('passed')
  })
})
