import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CaseId, FigureCheckReport } from '@deepseek-ai/dsh-patent-core'
import { putContentAddressed } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { createFigureDraft } from '../src/figure/draft.ts'
import { collectBlockingFindings, evaluateDraftDelivery, loadCaseArtifact } from '../src/figure/draft-delivery.ts'
import type { RenderCheckReport } from '../src/figure/render-check.ts'

/** 草稿定稿检查评估：渲染判据、交付复核与合规阻断项汇总。 */

const DRAFT = createFigureDraft({
  caseId: brandString<CaseId>('2026-TEST-001'),
  figureNumber: 1,
  typeId: 'mechanical.section',
  input: { entities: [{ type: 'text', role: 'numeral', text: '1' }] },
  render: { svgDigest: 'a'.repeat(64), previewPath: 'preview.png', findings: [] },
})

function page(width: string, height: string, body: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 120 160">`,
    body,
    '</svg>',
  ].join('')
}

const PORTRAIT = page('120mm', '160mm', '<rect x="20" y="20" width="40" height="30" fill="none" stroke="#000000" stroke-width="0.5"/>')
const LANDSCAPE = page('297mm', '210mm', '<rect x="20" y="20" width="40" height="30" fill="none" stroke="#000000" stroke-width="0.5"/>')
const SMALL_TEXT = page('120mm', '160mm', '<text x="20" y="40" font-size="1">1</text>')

function manyOutlines(): string {
  const rects: string[] = []
  for (let row = 0; row < 10; row += 1) {
    for (let col = 0; col < 21; col += 1) {
      rects.push(`<rect x="${String(5 + col * 9)}" y="${String(5 + row * 9)}" width="4" height="4" fill="none" stroke="#000000" stroke-width="0.35"/>`)
    }
  }
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297">',
    rects.join(''),
    '</svg>',
  ].join('')
}

describe('evaluateDraftDelivery', () => {
  it('evaluates clean pages with omitted and full render criteria', () => {
    const minimal = evaluateDraftDelivery({
      draft: DRAFT,
      figureInput: DRAFT.input,
      pageSvg: PORTRAIT,
      office: 'cnipa',
      patentType: 'invention',
    })
    expect(minimal.renderCriteria).toEqual({})
    expect(minimal.blockingFindings).toEqual([])
    expect(minimal.deliveryReview.status).toBe('passed')
    expect(minimal.compliance.status).toBe('passed')

    const full = evaluateDraftDelivery({
      draft: DRAFT,
      figureInput: DRAFT.input,
      pageSvg: PORTRAIT,
      office: 'cnipa',
      patentType: 'invention',
      compliance: { figureCount: 2, hasCaption: true },
      renderCriteria: { textClearanceMm: 1.5, minFontMm: 3, labelGapMm: 1.2, labelGapToleranceMm: 0.2 },
    })
    expect(full.renderCriteria).toEqual({ textClearanceMm: 1.5, minFontMm: 3, labelGapMm: 1.2, labelGapToleranceMm: 0.2 })
    expect(full.blockingFindings).toEqual([])
  })

  it('collects blocking and advisory differences from the three checks', () => {
    const blockingRender = evaluateDraftDelivery({
      draft: DRAFT,
      figureInput: DRAFT.input,
      pageSvg: SMALL_TEXT,
      office: 'cnipa',
      patentType: 'invention',
      renderCriteria: { minFontMm: 999 },
    })
    expect(blockingRender.renderReport.findings.map(finding => finding.check)).toContain('font-below-minimum')
    expect(blockingRender.blockingFindings.some(message => message.includes('font-below-minimum'))).toBe(true)

    const blockingDelivery = evaluateDraftDelivery({
      draft: DRAFT,
      figureInput: DRAFT.input,
      pageSvg: LANDSCAPE,
      office: 'cnipa',
      patentType: 'invention',
    })
    expect(blockingDelivery.deliveryReview.status).toBe('failed')
    expect(blockingDelivery.blockingFindings.some(message => message.includes('figure-orientation'))).toBe(true)

    const advisoryDelivery = evaluateDraftDelivery({
      draft: DRAFT,
      figureInput: DRAFT.input,
      pageSvg: LANDSCAPE,
      office: 'uspto',
      patentType: 'invention',
    })
    expect(advisoryDelivery.deliveryReview.status).toBe('passed')
    expect(advisoryDelivery.blockingFindings).toEqual([])

    const notMeasured = evaluateDraftDelivery({
      draft: DRAFT,
      figureInput: DRAFT.input,
      pageSvg: manyOutlines(),
      office: 'cnipa',
      patentType: 'invention',
    })
    expect(notMeasured.renderReport.findings.map(finding => finding.check)).toContain('not-measured')
    expect(notMeasured.blockingFindings).toEqual([])
  })

  it('aggregates blocking findings from synthetic reports and rejects corrupt stored artifacts', async () => {
    const render: RenderCheckReport = {
      textCount: 0,
      strokeWidthMm: [],
      orientationDeg: [],
      labelGaps: [],
      findings: [
        { check: 'ink-outside-canvas', message: '越界' },
        { check: 'not-measured', message: '未量测' },
        { check: 'leader-angle', advisory: true, message: '提示' },
      ],
    }
    const delivery: FigureCheckReport = {
      status: 'failed',
      summary: '交付复核',
      findings: [
        { check: 'figure-orientation', severity: 'blocking', message: '横向' },
        { check: 'figure-wording', severity: 'advisory', message: '提示' },
      ],
      assessmentIssues: [],
    }
    const compliance: FigureCheckReport = {
      status: 'failed',
      summary: '合规',
      findings: [{ check: 'color-policy', severity: 'blocking', message: '彩色' }],
      assessmentIssues: [],
    }
    expect(collectBlockingFindings(render, delivery, compliance)).toEqual([
      'ink-outside-canvas：越界',
      'figure-orientation：横向',
      'color-policy：彩色',
    ])

    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-delivery-'))
    try {
      const storedArray = await putContentAddressed(root, 'drawing_artifact', '[]')
      await expect(loadCaseArtifact(root, storedArray.ref)).rejects.toThrow('必须是 JSON 对象')
      const storedVersion2 = await putContentAddressed(root, 'drawing_artifact', '{"version":2}')
      await expect(loadCaseArtifact(root, storedVersion2.ref)).rejects.toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
