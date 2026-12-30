import { describe, expect, it } from 'vitest'
import { specPartOfHeading } from '@deepseek-ai/dsh-patent-core'
import type { Component, EvidenceRef, Relation } from '@deepseek-ai/dsh-patent-core'
import { extractFigureSemantics } from '../src/figure/semantics/extract.ts'

/** M2-1：说明书章节切分与部件／关系抽取。 */

const SPEC = `# 技术领域
本发明涉及一种传动装置。

# 发明内容
本发明提供一种壳体1，包括底座2。

# 附图说明
图1为传动装置的结构示意图。

# 具体实施方式
如图1所示，壳体1的顶部与底座2固定连接。
所述壳体1内设有电机3，电机3驱动所述转轴4旋转。
电机3与控制器5电连接，控制器5控制所述电机3启动。
`

/** 证据的公共断言。 */
function expectEvidence(evidence: readonly EvidenceRef[]): void {
  expect(evidence.length).toBeGreaterThan(0)
  for (const item of evidence) {
    expect(item.source).toBe('specification')
    if (item.source !== 'specification') continue
    expect(item.quote.trim()).not.toBe('')
    expect(item.documentDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(item.paragraph).toMatch(/^(?:技术领域|背景技术|发明内容|附图说明|具体实施方式)#\d+$/)
    expect(item.sourceContent.sha256).toBe(item.documentDigest)
    expect(item.sourceContent.mediaType).toBe('text/plain')
  }
}

/** 按标号取部件。 */
function componentOf(components: readonly Component[], numeral: string): Component {
  const component = components.find(candidate => candidate.numeral === numeral)
  if (component === undefined) throw new Error(`缺少标号 ${numeral}`)
  return component
}

/** 按端点与类别取关系。 */
function relationOf(
  relations: readonly Relation[],
  source: string,
  target: string,
  kind: Relation['kind'],
): Relation {
  const relation = relations.find(candidate =>
    candidate.kind === kind
    && candidate.source === `component:${source}`
    && candidate.target === `component:${target}`)
  if (relation === undefined) throw new Error(`缺少关系 ${source} -${kind}-> ${target}`)
  return relation
}

describe('说明书语义抽取', () => {
  it('按五部分顺序抽取部件并附原文证据', () => {
    const result = extractFigureSemantics({ specification: SPEC })
    expect(result.components.map(component => component.numeral)).toEqual(['1', '2', '3', '4', '5'])
    expect(result.components.map(component => component.name)).toEqual(['壳体', '底座', '电机', '转轴', '控制器'])
    expect(result.components.map(component => component.kind)).toEqual(Array.from({ length: 5 }, () => 'structure'))
    expect(result.issues).toEqual([])
    const housing = componentOf(result.components, '1')
    expect(housing.id).toBe('component:1')
    expectEvidence(housing.evidence)
    const housingParagraphs = housing.evidence.flatMap(item =>
      item.source === 'specification' ? [item.paragraph] : [])
    expect(housingParagraphs).toContain('发明内容#1')
    expect(housingParagraphs).toContain('具体实施方式#1')
    expect(housing.evidence.some(item => item.quote.includes('壳体1'))).toBe(true)
  })

  it('用同一来源引用与文档摘要贯穿全部证据', () => {
    const result = extractFigureSemantics({ specification: SPEC, sourceRef: 'case/42/spec.md' })
    for (const component of result.components) {
      for (const item of component.evidence) {
        expect(item.sourceContent.ref).toBe('case/42/spec.md')
        expect(item.sourceContent.sha256).toBe(item.documentDigest)
      }
    }
    for (const relation of result.relations) {
      for (const item of relation.evidence) expect(item.sourceContent.ref).toBe('case/42/spec.md')
    }
  })

  it('同一句中的两个部件生成一条带证据的关系', () => {
    const result = extractFigureSemantics({ specification: SPEC })
    const connects = relationOf(result.relations, '1', '2', 'connects')
    expect(connects.direction).toBe('undirected')
    expectEvidence(connects.evidence)
    expect(connects.evidence[0]?.quote).toContain('固定连接')
    expect(connects.id).toBe('relation:1:connects:2')

    const contains = relationOf(result.relations, '1', '3', 'contains')
    expect(contains.direction).toBe('directed')
    expect(contains.evidence[0]?.quote).toContain('设有电机3')

    const drives = relationOf(result.relations, '3', '4', 'drives')
    expect(drives.direction).toBe('directed')

    const electrical = relationOf(result.relations, '3', '5', 'electrical')
    expect(electrical.direction).toBe('undirected')
    expect(electrical.id).toBe('relation:3:electrical:5')

    const control = relationOf(result.relations, '5', '3', 'control_flow')
    expect(control.direction).toBe('directed')
  })

  it('关系动词按具体优先匹配', () => {
    const result = extractFigureSemantics({
      specification: `# 具体实施方式
壳体1与底座2转动连接。转轴4绕壳体1转动。壳体1与底座2电连接。`,
    })
    expect(result.relations.map(relation => relation.kind).sort()).toEqual(['connects', 'electrical', 'rotates'])
    expect(relationOf(result.relations, '1', '2', 'connects').direction).toBe('undirected')
    expect(relationOf(result.relations, '4', '1', 'rotates').direction).toBe('directed')
  })

  it('含三个以上部件的句子不猜测关系', () => {
    const result = extractFigureSemantics({
      specification: `# 具体实施方式
壳体1、底座2与转轴4相互连接。`,
    })
    expect(result.components).toHaveLength(3)
    expect(result.relations).toEqual([])
  })

  it('对称关系的反向表述合并为同一条关系', () => {
    const result = extractFigureSemantics({
      specification: `# 具体实施方式
壳体1与底座2连接。底座2与壳体1连接。`,
    })
    expect(result.relations).toHaveLength(1)
    expect(result.relations[0]?.evidence).toHaveLength(2)
  })

  it('同一标号指称不同名称时保留首次名称并记 unsupported', () => {
    const result = extractFigureSemantics({
      specification: `# 具体实施方式
壳体1内设有底座2。外壳1与底座2连接。`,
    })
    expect(result.components.map(component => component.name)).toEqual(['壳体', '底座'])
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]).toMatchObject({
      code: 'unsupported',
      severity: 'blocking',
      componentId: 'component:1',
    })
    expect(result.issues[0]?.message).toContain('壳体')
    expect(result.issues[0]?.message).toContain('外壳')
  })

  it('没有可识别章节时不生成对象并记 unsupported', () => {
    const result = extractFigureSemantics({ specification: '# 概述\n壳体1内设有底座2。' })
    expect(result.components).toEqual([])
    expect(result.relations).toEqual([])
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]).toMatchObject({ code: 'unsupported', severity: 'blocking' })
    expect(result.issues[0]?.message).toContain('五部分章节')
  })

  it('章节存在但没有部件标记时记 unsupported', () => {
    const result = extractFigureSemantics({ specification: '# 技术领域\n本发明涉及一种装置。' })
    expect(result.components).toEqual([])
    expect(result.relations).toEqual([])
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]?.message).toContain('部件标记')
  })

  it('跳过空段落', () => {
    const result = extractFigureSemantics({
      specification: '# 具体实施方式\n   \n\n壳体1内设有底座2。',
    })
    expect(result.components.map(component => component.numeral)).toEqual(['1', '2'])
  })

  it('重复冲突与重复证据只登记一次', () => {
    const result = extractFigureSemantics({
      specification: `# 具体实施方式
壳体1内设有底座2。外壳1与底座2连接。外壳1与底座2连接。`,
    })
    expect(result.components).toHaveLength(2)
    expect(result.issues).toHaveLength(1)
    expect(relationOf(result.relations, '1', '2', 'connects').evidence).toHaveLength(1)
  })

  it('同一句重复提到的部件只解析一次', () => {
    const result = extractFigureSemantics({
      specification: '# 具体实施方式\n壳体1与壳体1相邻。壳体1与底座2连接。',
    })
    expect(result.components).toHaveLength(2)
    expect(result.relations).toHaveLength(1)
  })

  it('章节顺序按 SPEC_PART_ORDER 而不是文档顺序', () => {
    const result = extractFigureSemantics({
      specification: `# 具体实施方式
底座2位于转轴4内。
# 发明内容
壳体1用于容纳部件。`,
    })
    expect(result.components.map(component => component.numeral)).toEqual(['1', '2', '4'])
  })

  it('章节标题映射复用五部分 id', () => {
    expect(specPartOfHeading('具体实施方式')).toBe('embodiment')
    expect(specPartOfHeading('技术领域')).toBe('technicalField')
    expect(specPartOfHeading('概述')).toBeUndefined()
  })

  it('关系句中的宾语保留正确部件名且不制造名称冲突（F-PAT-390）', () => {
    const result = extractFigureSemantics({
      specification: `# 具体实施方式
壳体1为金属。底座2为塑料。壳体1支撑底座2。`,
    })
    expect(result.components.map(component => component.name)).toEqual(['壳体', '底座'])
    expect(result.issues).toEqual([])
    const supports = relationOf(result.relations, '1', '2', 'supports')
    expect(supports.evidence[0]?.quote).toBe('壳体1支撑底座2。')

    const single = extractFigureSemantics({
      specification: `# 具体实施方式
壳体1支撑底座2。电机3驱动转轴4旋转。夹持部5夹持盖板6。`,
    })
    expect(single.components.map(component => component.name)).toEqual(['壳体', '底座', '电机', '转轴', '夹持部', '盖板'])
    expect(single.issues).toEqual([])
    relationOf(single.relations, '1', '2', 'supports')
    relationOf(single.relations, '3', '4', 'drives')
  })

  it('否定范围不生成正向关系（F-PAT-388）', () => {
    for (const sentence of [
      '壳体1未与底座2连接。',
      '壳体1不与底座2固定连接。',
      '底座2不支撑壳体1。',
      '壳体1与底座2并未电连接。',
      '壳体1与底座2未相邻。',
      '壳体1与底座2没有连接。',
      '壳体1与底座2并非连接。',
      '壳体1与底座2不直接连接。',
      '壳体1与底座2不得连接。',
      '壳体1与底座2不能连接。',
      '壳体1与底座2不连接也不支撑。',
      '壳体1与底座2连接关系不成立。',
    ]) {
      const result = extractFigureSemantics({ specification: `# 具体实施方式\n${sentence}` })
      expect(result.relations, sentence).toEqual([])
      expect(result.issues, sentence).toEqual([])
    }
  })

  it('双重否定与修饰语不消掉正向关系（F-PAT-388）', () => {
    const positive = extractFigureSemantics({
      specification: `# 具体实施方式
壳体1与底座2不可拆卸地连接。壳体1不可拆卸地连接底座2。壳体1与底座2并非不连接。壳体1与底座2不能不连接。壳体1与底座2由不同材料制成后连接。`,
    })
    expect(positive.components.map(component => component.name)).toEqual(['壳体', '底座'])
    expect(positive.issues).toEqual([])
    expect(positive.relations).toHaveLength(1)
    expect(positive.relations[0]?.kind).toBe('connects')
    expect(positive.relations[0]?.evidence).toHaveLength(5)

    const otherPredicate = extractFigureSemantics({
      specification: `# 具体实施方式
壳体1与底座2不旋转而支撑。`,
    })
    relationOf(otherPredicate.relations, '1', '2', 'supports')
  })

  it('被动句与容器在后的包含句反转关系方向（F-PAT-389）', () => {
    const cases: readonly { readonly sentence: string; readonly kind: Relation['kind']; readonly source: string; readonly target: string }[] = [
      { sentence: '电机3驱动底座2。', kind: 'drives', source: '3', target: '2' },
      { sentence: '底座2由电机3驱动。', kind: 'drives', source: '3', target: '2' },
      { sentence: '壳体1支撑底座2。', kind: 'supports', source: '1', target: '2' },
      { sentence: '底座2由壳体1支撑。', kind: 'supports', source: '1', target: '2' },
      { sentence: '底座2被壳体1支撑。', kind: 'supports', source: '1', target: '2' },
      { sentence: '壳体1受底座2支撑。', kind: 'supports', source: '2', target: '1' },
      { sentence: '控制器5控制电机3启动。', kind: 'control_flow', source: '5', target: '3' },
      { sentence: '电机3受控制器5控制启动。', kind: 'control_flow', source: '5', target: '3' },
      { sentence: '转轴4由电机3控制旋转。', kind: 'rotates', source: '3', target: '4' },
      { sentence: '壳体1包括底座2。', kind: 'contains', source: '1', target: '2' },
      { sentence: '底座2包括在壳体1中。', kind: 'contains', source: '1', target: '2' },
      { sentence: '底座2容纳在壳体1内。', kind: 'contains', source: '1', target: '2' },
      { sentence: '转轴4设于壳体1内。', kind: 'contains', source: '1', target: '4' },
      { sentence: '底座2由壳体1容纳。', kind: 'contains', source: '1', target: '2' },
      { sentence: '控制器1控制受控阀2。', kind: 'control_flow', source: '1', target: '2' },
    ]
    for (const item of cases) {
      const result = extractFigureSemantics({ specification: `# 具体实施方式\n${item.sentence}` })
      expect(result.issues, item.sentence).toEqual([])
      expect(result.relations, item.sentence).toHaveLength(1)
      expect(result.relations[0], item.sentence).toMatchObject({
        source: `component:${item.source}`,
        target: `component:${item.target}`,
        kind: item.kind,
      })
    }
  })
})
