import { describe, expect, it } from 'vitest'
import { compareFigureAnalysis } from '../src/figure/figure-comparison.ts'
import type { FigureComparisonSide } from '../src/figure/figure-comparison.ts'

/** 期望 vs 识图：缺标、多标、名称不符与图型不符的确定性口径。 */

function side(figureType: string | undefined, components: [string, string][]): FigureComparisonSide {
  return {
    ...(figureType === undefined ? {} : { figureType }),
    components: components.map(([refNumber, name]) => ({ refNumber, name })),
  }
}

describe('compareFigureAnalysis', () => {
  it('两侧一致时通过', () => {
    const report = compareFigureAnalysis({
      expected: side('flowchart', [['10', '壳体'], ['20', '盖板']]),
      actual: side('flowchart', [['20', '盖板'], ['10', '壳体']]),
    })
    expect(report.status).toBe('passed')
    expect(report.findings).toEqual([])
    expect(report.expectedCount).toBe(2)
    expect(report.actualCount).toBe(2)
    expect(report.summary).toContain('图文比对通过')
  })

  it('缺标与多标分别报出，按标号数值排序', () => {
    const report = compareFigureAnalysis({
      expected: side(undefined, [['10', '壳体'], ['2', '底座'], ['', '']]),
      actual: side(undefined, [['2', '底座'], ['30', '转轴']]),
    })
    expect(report.status).toBe('failed')
    expect(report.findings.map(finding => [finding.check, finding.ref])).toEqual([
      ['missing-mark', '10'],
      ['unexpected-mark', '30'],
    ])
    expect(report.findings[0]?.message).toContain('标号 10（壳体）')
    expect(report.summary).toContain('缺标 1 个')
    expect(report.summary).toContain('多标 1 个')
  })

  it('缺标一侧名称为空时消息不带括号', () => {
    const report = compareFigureAnalysis({
      expected: side(undefined, [['10', '']]),
      actual: side(undefined, []),
    })
    expect(report.findings[0]?.message).toBe('标号 10 在期望中出现，但识图未识别到')
  })

  it('名称只在两侧都非空且不同时算不符', () => {
    const report = compareFigureAnalysis({
      expected: side(undefined, [['10', '壳体'], ['20', '盖板'], ['30', '']]),
      actual: side(undefined, [['10', '底座'], ['20', '盖板'], ['30', '转轴']]),
    })
    expect(report.findings.map(finding => finding.check)).toEqual(['name-mismatch'])
    expect(report.findings[0]?.message).toContain('期望「壳体」，识图为「底座」')
    expect(report.summary).toContain('名称不符 1 个')
  })

  it('图型规范化后相同不报，不同时报在图型不符且排在最前', () => {
    const same = compareFigureAnalysis({
      expected: side('FlowChart', [['10', '壳体']]),
      actual: side(' flowchart ', [['10', '壳体']]),
    })
    expect(same.findings).toEqual([])

    const mismatch = compareFigureAnalysis({
      expected: side('flowchart', [['10', '壳体']]),
      actual: side('block_diagram', []),
    })
    expect(mismatch.findings[0]).toMatchObject({ check: 'figure-type-mismatch', ref: '' })
    expect(mismatch.summary).toContain('图型不符')
  })

  it('任一侧缺图型或两侧都为空串时不判图型', () => {
    for (const [expectedType, actualType] of [
      [undefined, 'flowchart'],
      ['flowchart', undefined],
      ['', 'flowchart'],
      ['flowchart', '  '],
    ] as const) {
      const report = compareFigureAnalysis({
        expected: side(expectedType, [['10', '壳体']]),
        actual: side(actualType, [['10', '壳体']]),
      })
      expect(report.findings).toEqual([])
    }
  })

  it('同一标号重复出现时保留第一个非空名称', () => {
    const report = compareFigureAnalysis({
      expected: side(undefined, [['10', ''], ['10', '壳体'], ['10', '另一个壳体']]),
      actual: side(undefined, [['10', '壳体']]),
    })
    expect(report.status).toBe('passed')
    expect(report.expectedCount).toBe(1)
  })

  it('重复标号先有名称后空时保留已有名称', () => {
    const report = compareFigureAnalysis({
      expected: side(undefined, [['10', '壳体'], ['10', '']]),
      actual: side(undefined, [['10', '壳体']]),
    })
    expect(report.findings).toEqual([])
  })

  it('两侧都没有标号时未评估，不得当作通过', () => {
    const report = compareFigureAnalysis({
      expected: side(undefined, []),
      actual: side(undefined, []),
    })
    expect(report.status).toBe('not_assessed')
    expect(report.summary).toContain('未评估')
  })

  it('明确缺标与未量测的图型信息并存时仍判失败', () => {
    const report = compareFigureAnalysis({
      expected: side('flowchart', [['10', '壳体']]),
      actual: side(undefined, []),
    })
    expect(report.status).toBe('failed')
    expect(report.findings[0]?.check).toBe('missing-mark')
  })

  it('relations report missing, unexpected, reversed, kind and figure mismatches', () => {
    const relation = (source: string, target: string, kind: string, extra: Record<string, unknown> = {}) => ({
      source, target, kind, ...extra,
    })
    const report = compareFigureAnalysis({
      expected: {
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }],
        relations: [
          relation('10', '20', 'connects', { direction: 'undirected' }),
          relation('10', '30', 'data_flow', { direction: 'directed' }),
          relation('10', '40', 'supports', { direction: 'directed' }),
          relation('10', '50', 'electrical', { direction: 'undirected' }),
          relation('10', '60', 'coaxial', { direction: 'undirected' }),
        ],
      },
      actual: {
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }],
        relations: [
          relation('20', '10', 'connects', { direction: 'undirected' }),
          relation('30', '10', 'data_flow', { direction: 'directed' }),
          relation('10', '40', 'drives', { direction: 'directed' }),
          relation('10', '50', 'electrical', { direction: 'undirected', figureNumber: 2 }),
          relation('70', '80', 'message', { direction: 'directed' }),
        ],
      },
    })
    expect(report.status).toBe('failed')
    expect(report.relationStatus).toBe('failed')
    expect(report.expectedRelationCount).toBe(5)
    expect(report.actualRelationCount).toBe(5)
    expect(report.findings.map(finding => finding.check)).toEqual([
      'reversed-relation',
      'relation-kind-mismatch',
      'relation-figure-mismatch',
      'missing-relation',
      'unexpected-relation',
    ])
  })

  it('marks relation comparison not assessed when direction or kind is unreadable', () => {
    const report = compareFigureAnalysis({
      expected: {
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }],
        relations: [{ source: '10', target: '20', kind: 'connects', direction: 'undirected' }],
      },
      actual: {
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }],
        relations: [{ source: '10', target: '20', kind: 'connects' }],
      },
    })
    expect(report.findings).toEqual([])
    expect(report.relationStatus).toBe('not_assessed')
    expect(report.status).toBe('not_assessed')
  })

  it('treats undirected endpoints as order-insensitive and passes matching relations', () => {
    const report = compareFigureAnalysis({
      expected: {
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
        relations: [{ source: '10', target: '20', kind: 'connects', direction: 'undirected' }],
      },
      actual: {
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
        relations: [{ source: '20', target: '10', kind: 'connected_to', direction: 'undirected' }],
      },
    })
    expect(report.relationStatus).toBe('passed')
    expect(report.status).toBe('passed')
    expect(report.findings).toEqual([])
  })

  it('does not let an unrelated unknown actual relation suppress missing relations', () => {
    const report = compareFigureAnalysis({
      expected: {
        components: [],
        relations: [{ source: '10', target: '20', kind: 'connects', direction: 'undirected' }],
      },
      actual: {
        components: [],
        relations: [{ source: '90', target: '99', kind: 'unknown' }],
      },
    })
    expect(report.findings.map(finding => finding.check)).toEqual(['missing-relation'])
    expect(report.relationStatus).toBe('failed')
    expect(report.status).toBe('failed')
  })

  it('marks expected unknown relation with a matching actual relation as not assessed', () => {
    const report = compareFigureAnalysis({
      expected: {
        components: [],
        relations: [{ source: '10', target: '20', kind: 'unknown' }],
      },
      actual: {
        components: [],
        relations: [{ source: '10', target: '20', kind: 'connects', direction: 'undirected' }],
      },
    })
    expect(report.findings).toEqual([])
    expect(report.relationStatus).toBe('not_assessed')
  })

  it('drops empty-endpoint relations, infers expected directions, and deduplicates', () => {
    const report = compareFigureAnalysis({
      expected: {
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
        relations: [
          { source: ' ', target: '20', kind: 'connects' },
          { source: '10', target: '20', kind: 'connects' },
          { source: '10', target: '20', kind: 'connects', direction: 'undirected' },
        ],
      },
      actual: {
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
        relations: [{ source: '20', target: '10', kind: 'connects', direction: 'undirected' }],
      },
    })
    expect(report.relationStatus).toBe('passed')
    expect(report.expectedRelationCount).toBe(1)
    expect(report.actualRelationCount).toBe(1)
  })

  it('marks an unknown expected relation without a matching actual as not assessed', () => {
    const report = compareFigureAnalysis({
      expected: {
        components: [],
        relations: [{ source: '10', target: '20', kind: 'unknown' }],
      },
      actual: { components: [], relations: [] },
    })
    expect(report.findings).toEqual([])
    expect(report.relationStatus).toBe('not_assessed')
  })

  it('reports direction mismatches for direct and crossed endpoints', () => {
    const direct = compareFigureAnalysis({
      expected: {
        figureNumber: 1,
        components: [],
        relations: [{ source: '10', target: '20', kind: 'data_flow', direction: 'directed' }],
      },
      actual: {
        figureNumber: 1,
        components: [],
        relations: [{ source: '10', target: '20', kind: 'data_flow', direction: 'undirected' }],
      },
    })
    expect(direct.findings[0]).toMatchObject({ check: 'reversed-relation', ref: '10→20' })
    expect(direct.findings[0]?.message).toContain('关系方向不符')
    expect(direct.findings[0]?.message).toContain('为 directed，识图为 undirected')

    const crossed = compareFigureAnalysis({
      expected: {
        figureNumber: 1,
        components: [],
        relations: [{ source: '10', target: '20', kind: 'data_flow', direction: 'directed' }],
      },
      actual: {
        figureNumber: 1,
        components: [],
        relations: [{ source: '20', target: '10', kind: 'data_flow', direction: 'undirected' }],
      },
    })
    expect(crossed.findings[0]).toMatchObject({ check: 'reversed-relation', ref: '10→20' })
  })

  it('does not match a direction mismatch across different figure numbers', () => {
    const report = compareFigureAnalysis({
      expected: {
        figureNumber: 1,
        components: [],
        relations: [{ source: '10', target: '20', kind: 'data_flow', direction: 'directed' }],
      },
      actual: {
        figureNumber: 2,
        components: [],
        relations: [{ source: '10', target: '20', kind: 'data_flow', direction: 'undirected' }],
      },
    })
    expect(report.findings.map(finding => finding.check)).toEqual(['missing-relation', 'unexpected-relation'])
  })

  it('treats a reversed unknown actual relation as covering the expected relation', () => {
    const report = compareFigureAnalysis({
      expected: {
        components: [],
        relations: [{ source: '10', target: '20', kind: 'connects', direction: 'directed' }],
      },
      actual: {
        components: [],
        relations: [{ source: '20', target: '10', kind: 'unknown' }],
      },
    })
    expect(report.findings).toEqual([])
    expect(report.relationStatus).toBe('not_assessed')
  })

  it('marks relation comparison not assessed when only one side provides relations', () => {
    const expectedOnly = compareFigureAnalysis({
      expected: {
        components: [{ refNumber: '10', name: '壳体' }],
        relations: [{ source: '10', target: '20', kind: 'connects' }],
      },
      actual: { components: [{ refNumber: '10', name: '壳体' }] },
    })
    expect(expectedOnly.relationStatus).toBe('not_assessed')
    expect(expectedOnly.expectedRelationCount).toBe(1)
    expect(expectedOnly.actualRelationCount).toBe(0)
    expect(expectedOnly.summary).toContain('未评估')

    const actualOnly = compareFigureAnalysis({
      expected: { components: [] },
      actual: {
        components: [],
        relations: [{ source: '10', target: '20', kind: 'connects', direction: 'undirected' }],
      },
    })
    expect(actualOnly.relationStatus).toBe('not_assessed')
    expect(actualOnly.expectedRelationCount).toBe(0)
    expect(actualOnly.actualRelationCount).toBe(1)
  })

  it('marks empty relation lists on both sides as not assessed', () => {
    const report = compareFigureAnalysis({
      expected: { components: [], relations: [] },
      actual: { components: [], relations: [] },
    })
    expect(report.relationStatus).toBe('not_assessed')
    expect(report.status).toBe('not_assessed')
    expect(report.summary).toContain('两侧都没有可比对的标号与关系')
  })

  it('marks unreadable relations with no marks as not assessed', () => {
    const report = compareFigureAnalysis({
      expected: {
        components: [],
        relations: [{ source: '10', target: '20', kind: 'connects', direction: 'undirected' }],
      },
      actual: {
        components: [],
        relations: [{ source: '10', target: '20', kind: 'connects' }],
      },
    })
    expect(report.findings).toEqual([])
    expect(report.relationStatus).toBe('not_assessed')
    expect(report.status).toBe('not_assessed')
    expect(report.summary).toContain('关系清单缺失或无法可靠判断')
  })
})
