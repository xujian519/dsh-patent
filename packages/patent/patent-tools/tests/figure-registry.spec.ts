import { describe, expect, it } from 'vitest'
import { DRAWING_TYPE_IDS } from '../src/figure/drawing-type.ts'
import {
  APPLICATION_TYPES,
  DRAWING_TYPE_REGISTRY_VERSION,
  assessFigureContent,
  detectFigureContainer,
  drawingRuleSet,
  figureContentKindForType,
  figurePurposeClues,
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

describe('图内容与容器识别', () => {
  const evidence = (id: string, paragraph = '[0012]') => ({
    id,
    evidence: [{ source: 'specification' as const, paragraph, quote: '壳体1' }],
  })

  it('图型映射到内容类别：流程图、曲线图、电路与结构图互不混淆', () => {
    expect(figureContentKindForType('flowchart')).toBe('process')
    expect(figureContentKindForType('plot')).toBe('effect')
    expect(figureContentKindForType('circuit')).toBe('circuit')
    expect(figureContentKindForType('cross_section')).toBe('structure')
    expect(figureContentKindForType('not-registered')).toBe('unknown')
  })

  it('图名线索识别效果与流程，不把结构名误判为性能图', () => {
    expect(figurePurposeClues('温度变化曲线图').effect).toBe(true)
    expect(figurePurposeClues('检测流程图').process).toBe(true)
    expect(figurePurposeClues('压力容器结构图').effect).toBe(false)
    expect(figurePurposeClues('压力容器结构图').structure).toBe(true)
  })

  it('位图容器与照片分开识别：PNG 与 <image> 只证明容器', () => {
    expect(detectFigureContainer({ path: 'fig.png' })).toEqual({ container: 'raster', embeddedRaster: false })
    expect(detectFigureContainer({ path: 'fig.svg', svg: '<svg><image href="a.png"/></svg>' }))
      .toEqual({ container: 'svg', embeddedRaster: true })
    expect(detectFigureContainer({ path: 'fig.svg', svg: '<svg><!-- <image/> --><line/></svg>' }))
      .toEqual({ container: 'svg', embeddedRaster: false })
  })

  it('容器识别覆盖缺省路径、内嵌图、未知扩展名与带路径的 SVG', () => {
    expect(figurePurposeClues(undefined)).toEqual({ effect: false, process: false, structure: false })
    expect(detectFigureContainer({})).toEqual({ container: 'unknown', embeddedRaster: false })
    expect(detectFigureContainer({ svg: '<svg><image href="a.png"/></svg>' }))
      .toEqual({ container: 'svg', embeddedRaster: true })
    expect(detectFigureContainer({ path: 'fig.png', svg: '<svg><image href="a.png"/></svg>' }))
      .toEqual({ container: 'raster', embeddedRaster: false })
    expect(detectFigureContainer({ path: 'fig.bmp' })).toEqual({ container: 'unknown', embeddedRaster: false })
  })

  it('内容评估覆盖缺省用途、未知图型、外观、效果线索与各类证据定位', () => {
    const unknownType = assessFigureContent({
      applicationType: 'utility_model',
      content: 'effect',
      source: 'vector',
    })
    expect(unknownType.status).toBe('failed')
    expect(unknownType.findings[0]?.message).toContain('未知')

    const process = assessFigureContent({
      applicationType: 'utility_model',
      content: 'process',
      source: 'vector',
    })
    expect(process.status).toBe('failed')
    expect(process.findings[0]?.message).toContain('未知')

    const appearance = assessFigureContent({
      applicationType: 'utility_model',
      typeId: 'appearance.view',
      purpose: '外观视图',
      source: 'vector',
    })
    expect(appearance.status).toBe('not_assessed')
    expect(appearance.findings[0]?.message).toContain('外观设计')

    const effectClue = assessFigureContent({
      applicationType: 'utility_model',
      typeId: 'mechanical.section',
      purpose: '性能曲线图',
      source: 'vector',
      components: [{
        id: 'c1',
        evidence: [
          { source: 'drawing', locator: 'svg#c1', quote: 'c1' },
          { source: 'user-confirmed', quote: '已确认' },
        ],
      }],
    })
    expect(effectClue.status).toBe('not_assessed')
    expect(effectClue.findings[0]?.message).toContain('效果、性能')
    expect(effectClue.basis).toEqual(['component:c1@svg#c1', 'component:c1@user-confirmed'])
  })

  it('实用新型：仅流程图或改名性能图失败，电路图有结构证据通过，缺证据未评估', () => {
    const flow = assessFigureContent({
      applicationType: 'utility_model',
      typeId: 'software.flow',
      purpose: '整体结构图',
      source: 'vector',
      components: [evidence('c1')],
    })
    expect(flow.status).toBe('failed')
    expect(flow.findings.find(finding => finding.rule === 'figure-shape-structure')?.status).toBe('failed')

    const renamedPlot = assessFigureContent({
      applicationType: 'utility_model',
      typeId: 'mechanical.plot',
      purpose: '整体结构图',
      source: 'vector',
      components: [evidence('c1')],
    })
    expect(renamedPlot.status).toBe('failed')
    expect(renamedPlot.findings.find(finding => finding.rule === 'figure-plot-only')?.status).toBe('failed')

    const circuit = assessFigureContent({
      applicationType: 'utility_model',
      typeId: 'electrical.circuit',
      purpose: '电路原理图',
      source: 'vector',
      components: [evidence('c1')],
      relations: [evidence('r1', '[0015]')],
    })
    expect(circuit.status).toBe('passed')
    expect(circuit.basis).toEqual(['component:c1@[0012]', 'relation:r1@[0015]'])

    const missing = assessFigureContent({
      applicationType: 'utility_model',
      typeId: 'mechanical.section',
      purpose: '剖视图',
      source: 'vector',
    })
    expect(missing.status).toBe('not_assessed')
    expect(missing.findings.find(finding => finding.rule === 'figure-shape-structure')?.message).toContain('缺少组件、视图或关系证据')

    const raster = assessFigureContent({
      applicationType: 'utility_model',
      typeId: 'mechanical.section',
      purpose: '剖视图',
      source: 'raster-container',
      components: [evidence('c1')],
    })
    expect(raster.status).toBe('not_assessed')
    expect(raster.findings.some(finding => finding.rule === 'figure-photo' && finding.status === 'not_assessed')).toBe(true)
  })

  it('照片按申请类型与经确认的例外处理', () => {
    const photo = assessFigureContent({
      applicationType: 'utility_model',
      typeId: 'mechanical.section',
      purpose: '实物照片',
      source: 'photo',
    })
    expect(photo.status).toBe('failed')
    expect(photo.findings.find(finding => finding.rule === 'figure-photo')?.status).toBe('failed')

    const inventionPhoto = assessFigureContent({
      applicationType: 'invention',
      typeId: 'mechanical.section',
      purpose: '实物照片',
      source: 'photo',
    })
    expect(inventionPhoto.status).toBe('passed')
    expect(inventionPhoto.findings.find(finding => finding.rule === 'figure-photo')?.advisory).toBe(true)

    const confirmed = assessFigureContent({
      applicationType: 'utility_model',
      typeId: 'mechanical.section',
      purpose: '实物照片',
      source: 'photo',
      photoExceptionConfirmed: true,
    })
    expect(confirmed.status).toBe('passed')
  })
})
