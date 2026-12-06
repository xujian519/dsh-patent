import { describe, expect, it } from 'vitest'
import { DRAWING_TYPE_IDS } from '../src/figure/drawing-type.ts'
import {
  APPLICATION_TYPES,
  DRAWING_TYPE_REGISTRY_VERSION,
  drawingRuleSet,
  figureRuleVerdict,
  isApplicationType,
  listDrawingTypes,
  resolveDrawingType,
} from '../src/figure/registry.ts'
import { figureTypeRef } from '../src/figure/pdir/expectation.ts'

/** M2-4：图型注册表、旧名别名与注册表版本。 */

const ALIASES: readonly (readonly [string, string])[] = [
  ['flowchart', 'software.flow'],
  ['state_diagram', 'software.state'],
  ['block_diagram', 'system.block'],
  ['component_hierarchy', 'system.hierarchy'],
  ['sequence_diagram', 'software.sequence'],
  ['circuit', 'electrical.circuit'],
  ['plot', 'mechanical.plot'],
  ['cross_section', 'mechanical.section'],
  ['appearance_view', 'appearance.view'],
  ['raw_dot', 'dot.raw'],
  ['template', 'template.generic'],
]

describe('图型注册表', () => {
  it('每个规范 id 解析回自身', () => {
    for (const id of DRAWING_TYPE_IDS) {
      const resolution = resolveDrawingType(id)
      expect(resolution.ok).toBe(true)
      if (resolution.ok) expect(resolution.type.id).toBe(id)
    }
  })

  it.each(ALIASES)('旧名 %s 解析为 %s', (alias, id) => {
    const resolution = resolveDrawingType(alias)
    expect(resolution.ok ? resolution.type.id : undefined).toBe(id)
  })

  it('未登记名称给出 unknown-type', () => {
    expect(resolveDrawingType('not-a-type')).toEqual({
      ok: false,
      code: 'unknown-type',
      message: '图型没有登记：not-a-type',
    })
  })

  it('escape hatch 只在非规划解析中可用', () => {
    for (const id of ['dot.raw', 'template.generic']) {
      expect(resolveDrawingType(id).ok).toBe(true)
      const planning = resolveDrawingType(id, { planning: true })
      expect(planning.ok).toBe(false)
      expect(planning.ok ? undefined : planning.code).toBe('escape-hatch')
    }
    expect(resolveDrawingType('flowchart', { planning: true }).ok).toBe(true)
  })

  it('列表按 id 码元升序且规划时排除 escape hatch', () => {
    const all = listDrawingTypes()
    expect(all.map(entry => entry.id)).toEqual([...DRAWING_TYPE_IDS].sort())
    expect(all).toHaveLength(DRAWING_TYPE_IDS.length)
    const planning = listDrawingTypes({ planning: true })
    expect(planning.map(entry => entry.id))
      .toEqual(all.map(entry => entry.id).filter(id => id !== 'dot.raw' && id !== 'template.generic'))
    expect(planning).toHaveLength(DRAWING_TYPE_IDS.length - 2)
  })

  it('列表每次返回新数组', () => {
    expect(listDrawingTypes()).not.toBe(listDrawingTypes())
  })

  it.each(ALIASES)('旧名 %s 经 typeRef 归一为 %s', (alias, id) => {
    const ref = figureTypeRef(alias)
    expect(ref.id).toBe(id)
    expect(ref.registryVersion).toBe(DRAWING_TYPE_REGISTRY_VERSION)
    expect(ref.digest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('typeRef 记录规范 id 与注册表版本', () => {
    const ref = figureTypeRef('flowchart')
    expect(ref.id).toBe('software.flow')
    expect(ref.registryVersion).toBe(DRAWING_TYPE_REGISTRY_VERSION)
    expect(ref.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(figureTypeRef('software.flow')).toEqual(ref)
  })
})

describe('申请类型规则裁剪', () => {
  it('只登记发明与实用新型，外观设计不在 PatentType', () => {
    expect([...APPLICATION_TYPES]).toEqual(['invention', 'utility_model'])
    expect(isApplicationType('invention')).toBe(true)
    expect(isApplicationType('utility_model')).toBe(true)
    expect(isApplicationType('design')).toBe(false)
  })

  it('发明：照片提示、仅曲线图允许、形状构造图提示复核', () => {
    const rules = drawingRuleSet('invention')
    expect(rules.applicationType).toBe('invention')
    expect(rules.rules).toEqual({
      'figure-photo': 'advisory',
      'figure-plot-only': 'allowed',
      'figure-shape-structure': 'advisory',
    })
    expect(figureRuleVerdict('invention', 'figure-photo')).toBe('advisory')
  })

  it('实用新型：照片、仅曲线图与形状构造缺口全部阻断', () => {
    const rules = drawingRuleSet('utility_model')
    expect(rules.applicationType).toBe('utility_model')
    expect(rules.rules).toEqual({
      'figure-photo': 'blocking',
      'figure-plot-only': 'blocking',
      'figure-shape-structure': 'blocking',
    })
    expect(figureRuleVerdict('utility_model', 'figure-plot-only')).toBe('blocking')
  })

  it('规则集随注册表版本进入 typeRef', () => {
    expect(DRAWING_TYPE_REGISTRY_VERSION).toBe(2)
    expect(figureTypeRef('flowchart').registryVersion).toBe(DRAWING_TYPE_REGISTRY_VERSION)
  })
})
