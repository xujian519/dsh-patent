import { describe, expect, it } from 'vitest'
import { checkClaimFigureCoverage, checkClaimMarkReferences } from '../src/figure/claim-figure-coverage.ts'
import type { ClaimFeatureBinding, FigureMarkEntry } from '../src/figure/claim-figure-coverage.ts'

const figures: FigureMarkEntry[] = [
  { figureNumber: 1, components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }] },
  { figureNumber: 2, components: [{ refNumber: '10', name: '壳体' }] },
]

describe('checkClaimFigureCoverage', () => {
  it('全部特征都指向图面存在的标号时通过', () => {
    const report = checkClaimFigureCoverage([
      { claimId: 'claim_1', feature: '壳体', refNumbers: ['10'] },
      { claimId: 'claim_1', feature: '盖板', refNumbers: ['20'] },
    ], figures)

    expect(report.referenceStatus).toBe('passed')
    expect(report.boundFeatureCount).toBe(2)
    expect(report.unboundFeatureCount).toBe(0)
    expect(report.findings).toEqual([])
    expect(report.summary).toContain('权项要素图面覆盖检查通过')
  })

  it('特征文本为空时报告 feature-empty 且不进入标号判定', () => {
    const report = checkClaimFigureCoverage([
      { claimId: 'claim_1', feature: '   ', refNumbers: ['10'] },
    ], figures)

    expect(report.referenceStatus).toBe('failed')
    expect(report.findings).toEqual([
      expect.objectContaining({ check: 'feature-empty', claimId: 'claim_1', feature: '' }),
    ])
    expect(report.summary).toContain('特征文本为空 1 条')
  })

  it('未指定任何标号时报告 feature-unbound', () => {
    const report = checkClaimFigureCoverage([
      { claimId: 'claim_2', feature: '弹簧', refNumbers: [] },
    ], figures)

    expect(report.referenceStatus).toBe('failed')
    expect(report.findings[0]).toMatchObject({ check: 'feature-unbound', feature: '弹簧' })
    expect(report.summary).toContain('未指定附图标记 1 条')
  })

  it('标号列表全是空白串时同样视为未指定', () => {
    const report = checkClaimFigureCoverage([
      { claimId: 'claim_2', feature: '弹簧', refNumbers: ['  ', '\t'] },
    ], figures)

    expect(report.findings[0]).toMatchObject({ check: 'feature-unbound' })
  })

  it('标号不在任何图中时逐条报告 ref-not-on-figure', () => {
    const report = checkClaimFigureCoverage([
      { claimId: 'claim_3', feature: '底座', refNumbers: ['99'] },
    ], figures)

    expect(report.referenceStatus).toBe('failed')
    expect(report.findings).toEqual([
      expect.objectContaining({ check: 'ref-not-on-figure', ref: '99' }),
    ])
    expect(report.summary).toContain('指向的标号不在图面 1 处')
  })

  it('一个特征的多个标号部分缺失时只报缺失的那些', () => {
    const report = checkClaimFigureCoverage([
      { claimId: 'claim_3', feature: '装配体', refNumbers: ['10', '99', '20'] },
    ], figures)

    expect(report.findings).toHaveLength(1)
    expect(report.findings[0]).toMatchObject({ check: 'ref-not-on-figure', ref: '99' })
    expect(report.boundFeatureCount).toBe(0)
  })

  it('图面为空时所有标号都判为不在图中', () => {
    const report = checkClaimFigureCoverage([
      { claimId: 'claim_1', feature: '壳体', refNumbers: ['10'] },
    ], [])

    expect(report.findings[0]).toMatchObject({ check: 'ref-not-on-figure', ref: '10' })
  })

  it('图面组件标号为空串时不进已知标号集合', () => {
    const report = checkClaimFigureCoverage(
      [{ claimId: 'claim_1', feature: '壳体', refNumbers: [''] }],
      [{ figureNumber: 1, components: [{ refNumber: '  ', name: '空标号' }] }],
    )

    // 空标号在 binding 侧先被过滤，落成「未指定」而不是「不在图面」
    expect(report.findings[0]).toMatchObject({ check: 'feature-unbound' })
  })

  it('U1 这类非数字占位标号按原样核对', () => {
    const report = checkClaimFigureCoverage(
      [{ claimId: 'claim_1', feature: '未编号部件', refNumbers: ['U1'] }],
      [{ figureNumber: 1, components: [{ refNumber: 'U1', name: '阀体' }] }],
    )

    expect(report.referenceStatus).toBe('passed')
  })

  it('绑定为空时不报告覆盖通过', () => {
    const report = checkClaimFigureCoverage([], figures)

    expect(report.referenceStatus).toBe('not_assessed')
    expect(report.boundFeatureCount).toBe(0)
    expect(report.unboundFeatureCount).toBe(0)
    expect(report.summary).toBe('未提供任何权利要求技术特征，无法核对图面覆盖。')
  })

  it('多条发现时摘要逐类计数', () => {
    const bindings: ClaimFeatureBinding[] = [
      { claimId: 'claim_1', feature: '', refNumbers: ['10'] },
      { claimId: 'claim_2', feature: '弹簧', refNumbers: [] },
      { claimId: 'claim_3', feature: '底座', refNumbers: ['99'] },
      { claimId: 'claim_4', feature: '壳体', refNumbers: ['10'] },
    ]
    const report = checkClaimFigureCoverage(bindings, figures)

    expect(report.boundFeatureCount).toBe(1)
    expect(report.unboundFeatureCount).toBe(3)
    expect(report.summary).toContain('特征文本为空 1 条')
    expect(report.summary).toContain('未指定附图标记 1 条')
    expect(report.summary).toContain('指向的标号不在图面 1 处')
  })

  it('splits reference, relation and semantic review statuses', () => {
    const report = checkClaimFigureCoverage(
      [
        {
          claimId: 'claim_1',
          feature: '壳体与盖板连接',
          refNumbers: ['10', '20'],
          figureNumber: 1,
          relation: { source: '10', target: '20', kind: 'connects' },
        },
      ],
      [
        {
          figureNumber: 1,
          components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
          relations: [{ source: '20', target: '10', kind: 'connects', direction: 'undirected' }],
        },
      ],
      { semanticReviewStatus: 'passed' },
    )
    expect(report.referenceStatus).toBe('passed')
    expect(report.relationStatus).toBe('passed')
    expect(report.semanticReviewStatus).toBe('passed')
  })

  it('fails relation checks when endpoints exist only on different figures', () => {
    const report = checkClaimFigureCoverage(
      [
        {
          claimId: 'claim_1',
          feature: '壳体与盖板连接',
          refNumbers: ['10', '20'],
          relation: { source: '10', target: '20', kind: 'connects' },
        },
      ],
      [
        { figureNumber: 1, components: [{ refNumber: '10', name: '壳体' }], relations: [] },
        { figureNumber: 2, components: [{ refNumber: '20', name: '盖板' }], relations: [] },
      ],
    )
    expect(report.referenceStatus).toBe('passed')
    expect(report.relationStatus).toBe('failed')
    expect(report.findings.map(finding => finding.check)).toEqual(['missing-relation'])
  })

  it('marks relation status not assessed when figure relation data is absent', () => {
    const report = checkClaimFigureCoverage(
      [
        {
          claimId: 'claim_1',
          feature: '壳体与盖板连接',
          refNumbers: ['10', '20'],
          relation: { source: '10', target: '20', kind: 'connects' },
        },
      ],
      [{ figureNumber: 1, components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }] }],
    )
    expect(report.relationStatus).toBe('not_assessed')
    expect(report.semanticReviewStatus).toBe('not_assessed')
    expect(report.referenceStatus).toBe('passed')
  })

  it('limits reference and relation checks to a specified figure', () => {
    const report = checkClaimFigureCoverage(
      [
        {
          claimId: 'claim_1',
          feature: '盖板',
          refNumbers: ['20'],
          figureNumber: 1,
        },
        {
          claimId: 'claim_2',
          feature: '壳体与盖板连接',
          refNumbers: ['10', '20'],
          figureNumber: 2,
          relation: { source: '10', target: '20', kind: 'connects' },
        },
      ],
      [
        {
          figureNumber: 1,
          components: [{ refNumber: '10', name: '壳体' }],
          relations: [],
        },
        {
          figureNumber: 2,
          components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
          relations: [{ source: '10', target: '20', kind: 'connects', direction: 'undirected' }],
        },
      ],
    )
    expect(report.findings.map(finding => finding.check)).toEqual(['ref-not-on-figure'])
    expect(report.referenceStatus).toBe('failed')
    expect(report.relationStatus).toBe('passed')
  })

  it('reports reversed-relation when declared direction differs from the figure relation', () => {
    const report = checkClaimFigureCoverage(
      [{
        claimId: 'claim_1',
        feature: '底座支撑壳体',
        refNumbers: ['10', '20'],
        figureNumber: 1,
        relation: { source: '10', target: '20', kind: 'supports', direction: 'directed' },
      }],
      [{
        figureNumber: 1,
        components: [{ refNumber: '10', name: '底座' }, { refNumber: '20', name: '壳体' }],
        relations: [{ source: '10', target: '20', kind: 'supports', direction: 'undirected' }],
      }],
    )
    expect(report.relationStatus).toBe('failed')
    expect(report.findings.map(finding => finding.check)).toEqual(['reversed-relation'])
  })

  it('passes a declared relation found in one figure even when another figure has no relation data', () => {
    const report = checkClaimFigureCoverage(
      [{
        claimId: 'claim_1',
        feature: '壳体与盖板连接',
        refNumbers: ['10', '20'],
        relation: { source: '10', target: '20', kind: 'connects' },
      }],
      [
        {
          figureNumber: 1,
          components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
          relations: [{ source: '10', target: '20', kind: 'connects', direction: 'undirected' }],
        },
        {
          figureNumber: 2,
          components: [{ refNumber: '10', name: '壳体' }],
        },
      ],
    )
    expect(report.relationStatus).toBe('passed')
    expect(report.findings).toEqual([])
  })

  it('does not let an unrelated unknown actual relation suppress missing-relation', () => {
    const report = checkClaimFigureCoverage(
      [{
        claimId: 'claim_1',
        feature: '壳体与盖板连接',
        refNumbers: ['10', '20'],
        figureNumber: 1,
        relation: { source: '10', target: '20', kind: 'connects' },
      }],
      [{
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
        relations: [{ source: '90', target: '99', kind: 'unknown' }],
      }],
    )
    expect(report.relationStatus).toBe('failed')
    expect(report.findings.map(finding => finding.check)).toEqual(['missing-relation'])
  })

  it('skips figure relations with empty endpoints and treats empty or unknown declared relations as unassessed', () => {
    const report = checkClaimFigureCoverage(
      [
        {
          claimId: 'claim_1',
          feature: '壳体与盖板连接',
          refNumbers: ['10', '20'],
          figureNumber: 1,
          relation: { source: '10', target: '20', kind: 'unknown', direction: 'directed' },
        },
        {
          claimId: 'claim_2',
          feature: '壳体与盖板连接',
          refNumbers: ['10', '20'],
          figureNumber: 1,
          relation: { source: '  ', target: '20', kind: 'connects' },
        },
      ],
      [{
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
        relations: [{ source: ' ', target: '20', kind: 'connects', direction: 'directed' }],
      }],
    )
    expect(report.relationStatus).toBe('not_assessed')
    expect(report.findings).toEqual([])
  })

  it('reports kind-mismatch and summarizes the count', () => {
    const report = checkClaimFigureCoverage(
      [{
        claimId: 'claim_1',
        feature: '壳体支撑盖板',
        refNumbers: ['10', '20'],
        figureNumber: 1,
        relation: { source: '10', target: '20', kind: 'supports', direction: 'directed' },
      }],
      [{
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
        relations: [{ source: '10', target: '20', kind: 'connects', direction: 'directed' }],
      }],
    )
    expect(report.relationStatus).toBe('failed')
    expect(report.findings.map(finding => finding.check)).toEqual(['relation-kind-mismatch'])
    expect(report.findings[0]?.message).toContain('图面为 connects')
    expect(report.summary).toContain('关系类型不符 1 条')

    const swapped = checkClaimFigureCoverage(
      [{
        claimId: 'claim_1',
        feature: '壳体支撑盖板',
        refNumbers: ['10', '20'],
        figureNumber: 1,
        relation: { source: '10', target: '20', kind: 'supports', direction: 'directed' },
      }],
      [{
        figureNumber: 1,
        components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
        relations: [{ source: '20', target: '10', kind: 'connects', direction: 'directed' }],
      }],
    )
    expect(swapped.findings.map(finding => finding.check)).toEqual(['relation-kind-mismatch'])
  })

  it('reports figure-mismatch when the relation exists only on another figure', () => {
    const report = checkClaimFigureCoverage(
      [{
        claimId: 'claim_1',
        feature: '壳体与盖板连接',
        refNumbers: ['10', '20'],
        figureNumber: 1,
        relation: { source: '10', target: '20', kind: 'connects' },
      }],
      [
        {
          figureNumber: 1,
          components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
          relations: [
            { source: '10', target: '99', kind: 'connects', direction: 'undirected' },
          ],
        },
        {
          figureNumber: 2,
          components: [{ refNumber: '10', name: '壳体' }, { refNumber: '20', name: '盖板' }],
          relations: [{ source: '10', target: '20', kind: 'connects', direction: 'undirected' }],
        },
      ],
    )
    expect(report.relationStatus).toBe('failed')
    expect(report.findings.map(finding => finding.check)).toEqual(['relation-figure-mismatch'])
    expect(report.findings[0]?.message).toContain('只在图 2 中找到')
    expect(report.summary).toContain('关系图号不符 1 条')
  })

  it('detects reversed directed relations and reversed undirected endpoints', () => {
    const directed = checkClaimFigureCoverage(
      [{
        claimId: 'claim_1',
        feature: '底座支撑壳体',
        refNumbers: ['10', '20'],
        figureNumber: 1,
        relation: { source: '10', target: '20', kind: 'supports', direction: 'directed' },
      }],
      [{
        figureNumber: 1,
        components: [{ refNumber: '10', name: '底座' }, { refNumber: '20', name: '壳体' }],
        relations: [{ source: '20', target: '10', kind: 'supports', direction: 'directed' }],
      }],
    )
    expect(directed.findings.map(finding => finding.check)).toEqual(['reversed-relation'])

    const undirected = checkClaimFigureCoverage(
      [{
        claimId: 'claim_1',
        feature: '底座与壳体连接',
        refNumbers: ['10', '20'],
        figureNumber: 1,
        relation: { source: '10', target: '20', kind: 'connects', direction: 'undirected' },
      }],
      [{
        figureNumber: 1,
        components: [{ refNumber: '10', name: '底座' }, { refNumber: '20', name: '壳体' }],
        relations: [{ source: '20', target: '10', kind: 'connects', direction: 'directed' }],
      }],
    )
    expect(undirected.findings.map(finding => finding.check)).toEqual(['reversed-relation'])
  })

  it('marks scoped feature and relation bindings on unavailable figures as unassessed', () => {
    const report = checkClaimFigureCoverage(
      [
        { claimId: 'claim_1', feature: '壳体', refNumbers: ['10'], figureNumber: 1 },
        {
          claimId: 'claim_1',
          feature: '壳体与盖板连接',
          refNumbers: ['10', '20'],
          figureNumber: 2,
          relation: { source: '10', target: '20', kind: 'connects' },
        },
      ],
      figures,
      {
        unavailableFigures: [
          { figureNumber: 1, reason: '图 1 缺少结构化图面数据' },
          { figureNumber: 2, reason: '图 2 缺少结构化图面数据' },
        ],
      },
    )
    expect(report.findings).toEqual([])
    expect(report.boundFeatureCount).toBe(0)
    expect(report.referenceStatus).toBe('not_assessed')
    expect(report.relationStatus).toBe('not_assessed')
  })

  it('reports references against a figure number missing from the figure list', () => {
    const report = checkClaimFigureCoverage(
      [{ claimId: 'claim_1', feature: '壳体', refNumbers: ['10'], figureNumber: 99 }],
      [{ figureNumber: 1, components: [{ refNumber: '10', name: '壳体' }], relations: [] }],
    )
    expect(report.findings[0]).toMatchObject({ check: 'ref-not-on-figure', figureNumber: 99 })
    expect(report.findings[0]?.message).toContain('不在图 99 中')
  })
})

describe('checkClaimMarkReferences', () => {
  const oneFigure = [{ figureNumber: 1, usable: true, components: [{ refNumber: '1', name: '壳体' }] }]

  it('splits not applicable, passed and failed on claim mark references', () => {
    expect(checkClaimMarkReferences('一种装置，包括壳体。', oneFigure)).toMatchObject({
      status: 'not_applicable',
      referencedMarks: [],
      missingMarks: [],
    })
    expect(checkClaimMarkReferences('一种装置，包括壳体（1）。', oneFigure)).toMatchObject({
      status: 'passed',
      referencedMarks: ['1'],
      missingMarks: [],
    })
    expect(checkClaimMarkReferences('一种装置，包括壳体（9）。', oneFigure)).toMatchObject({
      status: 'failed',
      referencedMarks: ['9'],
      missingMarks: ['9'],
    })
  })

  it('marks missing or unreliable claims as not assessed', () => {
    expect(checkClaimMarkReferences(undefined, oneFigure).status).toBe('not_assessed')
    expect(checkClaimMarkReferences('   ', oneFigure).status).toBe('not_assessed')
    const bare = checkClaimMarkReferences('一种装置，包括壳体1。', oneFigure)
    expect(bare.status).toBe('not_assessed')
    expect(bare.unreliableMarks).toEqual(['壳体1'])
  })

  it('does not read step ordinals or physical quantities as claim marks', () => {
    expect(checkClaimMarkReferences('一种方法，包括步骤（1）和步骤1。', oneFigure).status).toBe('not_applicable')
    expect(checkClaimMarkReferences('一种装置，壁厚10毫米，包括壳体。', oneFigure).status).toBe('not_applicable')
  })

  it('ignores blank component references while checking claim mark existence', () => {
    const blank = checkClaimMarkReferences('一种装置，包括壳体（1）。', [
      { usable: true, components: [{ refNumber: '   ' }] },
    ])
    expect(blank.status).toBe('failed')
    expect(blank.missingMarks).toEqual(['1'])
  })

  it('looks for claim marks across all figures and does not blame an incomplete figure set', () => {
    const figures = [
      { figureNumber: 1, usable: true, components: [{ refNumber: '1', name: '壳体' }] },
      { figureNumber: 2, usable: true, components: [{ refNumber: '2', name: '盖板' }] },
    ]
    expect(checkClaimMarkReferences('一种装置，包括壳体（1）和盖板（2）。', figures).status).toBe('passed')
    const incomplete = [{ figureNumber: 1, usable: false, components: [{ refNumber: '1', name: '壳体' }] }]
    expect(checkClaimMarkReferences('一种装置，包括壳体（9）。', incomplete).status).toBe('not_assessed')
  })
})
