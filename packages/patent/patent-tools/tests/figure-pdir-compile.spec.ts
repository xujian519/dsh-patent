import { describe, expect, it } from 'vitest'
import type {
  CaseId,
  Component,
  ComponentId,
  EvidenceRef,
  FigureId,
  PdirSemantic,
  RelationId,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  assemblePdir,
  compilePdir,
  compilePdirFigure,
  PDIR_FIGURE_PLUGINS,
  PdirCompileError,
  resolveDrawingTypeId,
} from '../src/figure/pdir/index.ts'
import { readExplicitNumerals } from '../src/figure/pdir/shared.ts'
import type { PdirNumeralAssignment } from '../src/figure/pdir/index.ts'
import type { FigureTypeCompileResult, FigureTypePayloadFor } from '../src/figure/pdir.ts'

/** M1-4：PDIR-S 编译、跨图合并、来源登记与标号对齐。 */

const CASE_ID = 'case-4' as CaseId

/** 图型编译请求。 */
function compileOne(
  typeId: string,
  input: JsonValue,
  figureId: FigureId = 'fig-1' as FigureId,
  figureNumber = 1,
): FigureTypeCompileResult {
  return compilePdirFigure({ figureId, figureNumber, typeId, input })
}

/** 案件级编译。 */
function compileRequest(
  figures: readonly { readonly figureId: FigureId; readonly figureNumber: number; readonly typeId: string; readonly input: JsonValue }[],
  numerals?: readonly PdirNumeralAssignment[],
): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures,
    ...(numerals === undefined ? {} : { numerals }),
  })
}

/** 直接合并已编译结果。 */
function assemble(
  figures: readonly FigureTypeCompileResult[],
  numerals?: readonly PdirNumeralAssignment[],
): PdirSemantic {
  return assemblePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures,
    ...(numerals === undefined ? {} : { numerals }),
  })
}

const FLOWCHART = {
  figure_type: 'flowchart',
  steps: [
    { id: 'start', label: '开始', next: ['end'] },
    { id: 'end', label: '结束', next: [] },
  ],
}

describe('PDIR-S 编译', () => {
  it('lifts a legacy flowchart into one case-level document', () => {
    const semantic = compileRequest([
      { figureId: 'fig-1' as FigureId, figureNumber: 1, typeId: 'flowchart', input: FLOWCHART },
    ])
    expect(semantic.document.version).toBe(1)
    expect(semantic.document.caseId).toBe(CASE_ID)
    expect(semantic.document.applicationType).toBe('invention')
    expect(semantic.document.components.map(component => component.id)).toEqual(['start', 'end'])
    expect(semantic.document.components.map(component => component.name)).toEqual(['开始', '结束'])
    expect(semantic.document.relations).toHaveLength(1)
    const relation = semantic.document.relations[0]
    expect(relation?.kind).toBe('data_flow')
    expect(relation?.direction).toBe('directed')
    expect(relation?.source).toBe('start')
    expect(relation?.target).toBe('end')
    expect(semantic.document.sources).toEqual([])
    expect(semantic.figures[0]?.typeId).toBe('software.flow')
    expect(semantic.figures[0]?.components).toEqual(
      semantic.document.components.map(component => component.id),
    )
    expect(semantic.figures[0]?.relations).toEqual([relation?.id])
    expect(resolveDrawingTypeId('flowchart')).toBe('software.flow')
    expect(resolveDrawingTypeId('software.flow')).toBe('software.flow')
    expect(PDIR_FIGURE_PLUGINS.map(plugin => plugin.typeId).sort()).toEqual([
      'appearance.view',
      'dot.raw',
      'electrical.circuit',
      'mechanical.assembly',
      'mechanical.plot',
      'mechanical.section',
      'mechanical.structure',
      'software.flow',
      'software.sequence',
      'software.state',
      'system.block',
      'system.hierarchy',
      'template.generic',
    ])
  })

  it('accepts canonical ids and inputs without figure_type', () => {
    const semantic = compileRequest([
      {
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'mechanical.structure',
        input: { model_path: '/tmp/a.step' },
      },
    ])
    expect(semantic.figures[0]?.typeId).toBe('mechanical.structure')
    expect(semantic.document.components).toEqual([])
    expect(semantic.figures[0]?.views.map(view => view.name)).toEqual(['iso', 'front', 'top', 'right'])
  })

  it('merges shared components across panels', () => {
    const semantic = compileRequest([
      {
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'flowchart',
        input: {
          figure_type: 'flowchart',
          steps: [
            { id: 'a', label: '开始', next: ['b'] },
            { id: 'b', label: '结束', next: [] },
          ],
        },
      },
      {
        figureId: 'fig-2' as FigureId,
        figureNumber: 2,
        typeId: 'flowchart',
        input: {
          figure_type: 'flowchart',
          steps: [
            { id: 'a', label: '开始', next: ['c'] },
            { id: 'c', label: '判定', next: [] },
          ],
        },
      },
    ])
    expect(semantic.document.components.map(component => component.id)).toEqual(['a', 'b', 'c'])
    expect(semantic.document.relations).toHaveLength(2)
    expect(semantic.figures[0]?.components).toEqual(['a', 'b'])
    expect(semantic.figures[1]?.components).toEqual(['a', 'c'])
  })

  it('rejects duplicate figure ids and numbers', () => {
    const first = compileOne('flowchart', FLOWCHART, 'fig-1' as FigureId, 1)
    expect(() => assemble([first, { ...first, figure: { ...first.figure, number: 2 } }]))
      .toThrow(PdirCompileError)
    expect(() => assemble([first, {
      ...first,
      figure: { ...first.figure, id: 'fig-2' as FigureId },
    }])).toThrow(PdirCompileError)
  })

  it('rejects unknown or mismatched figure types', () => {
    expect(() => resolveDrawingTypeId('unknown')).toThrow(PdirCompileError)
    expect(resolveDrawingTypeId('mechanical.assembly')).toBe('mechanical.assembly')
    expect(() => compileOne('flowchart', { ...FLOWCHART, figure_type: 'circuit' }))
      .toThrow(PdirCompileError)
    expect(() => compileOne('flowchart', { ...FLOWCHART, figure_type: 'unknown' }))
      .toThrow(PdirCompileError)
    expect(() => compileOne('flowchart', null)).toThrow(PdirCompileError)
    expect(compileOne('software.flow', { ...FLOWCHART, figure_type: 1 }).figure.typeId)
      .toBe('software.flow')
    expect(() => assemble([])).toThrow(PdirCompileError)
    expect(() => compileRequest([])).toThrow(PdirCompileError)
  })

  it('rejects conflicting component definitions across figures', () => {
    const first = compileOne('flowchart', {
      figure_type: 'flowchart',
      steps: [{ id: 'a', label: '开始', next: [] }],
    }, 'fig-1' as FigureId, 1)
    const second = compileOne('flowchart', {
      figure_type: 'flowchart',
      steps: [{ id: 'a', label: '另一部件', next: [] }],
    }, 'fig-2' as FigureId, 2)
    expect(() => assemble([first, second])).toThrow(PdirCompileError)
  })

  it('rejects conflicting relation definitions and accepts identical duplicates', () => {
    const first = compileOne('flowchart', {
      figure_type: 'flowchart',
      steps: [
        { id: 'a', label: '开始', next: ['b'] },
        { id: 'b', label: '结束', next: [] },
      ],
    }, 'fig-1' as FigureId, 1)
    const second = compileOne('flowchart', {
      figure_type: 'flowchart',
      steps: [
        { id: 'a', label: '开始', next: ['c'] },
        { id: 'c', label: '判定', next: [] },
      ],
    }, 'fig-2' as FigureId, 2)
    const relation = first.relations[0]
    if (relation === undefined) throw new Error('expected relation')
    const conflicting: FigureTypeCompileResult = {
      ...second,
      relations: [{ ...(second.relations[0] as FigureTypeCompileResult['relations'][number]), id: relation.id }],
      figure: { ...second.figure, relations: [relation.id] },
    }
    expect(() => assemble([first, conflicting])).toThrow(PdirCompileError)

    const duplicate: FigureTypeCompileResult = {
      ...first,
      figure: { ...first.figure, id: 'fig-2' as FigureId, number: 2 },
    }
    const merged = assemble([first, duplicate])
    expect(merged.document.relations).toHaveLength(1)
    expect(merged.figures).toHaveLength(2)
  })

  it('rejects figure references and relation endpoints outside the document', () => {
    const base = compileOne('flowchart', FLOWCHART)
    const relation = base.relations[0]
    if (relation === undefined) throw new Error('expected relation')

    expect(() => assemble([{
      ...base,
      figure: { ...base.figure, components: [...base.figure.components, 'ghost' as ComponentId] },
    }])).toThrow(PdirCompileError)

    expect(() => assemble([{
      ...base,
      figure: { ...base.figure, relations: [...base.figure.relations, 'ghost-rel' as RelationId] },
    }])).toThrow(PdirCompileError)

    expect(() => assemble([{
      ...base,
      relations: [{ ...relation, source: 'ghost' as ComponentId }],
    }])).toThrow(PdirCompileError)

    expect(() => assemble([{
      ...base,
      relations: [{ ...relation, target: 'ghost' as ComponentId }],
    }])).toThrow(PdirCompileError)

    expect(() => assemble([{
      ...base,
      figure: {
        ...base.figure,
        components: base.figure.components.filter(id => id !== relation.source),
      },
    }])).toThrow(PdirCompileError)

    expect(() => assemble([{
      ...base,
      figure: {
        ...base.figure,
        components: base.figure.components.filter(id => id !== relation.target),
      },
    }])).toThrow(PdirCompileError)
  })

  it('aligns the numeral table by sanitized componentId', () => {
    const result = compileOne('flowchart', {
      figure_type: 'flowchart',
      steps: [{ id: 'a b', label: '开始', next: [] }],
    })
    expect(result.components[0]?.id).toBe('a_b')
    const semantic = compileRequest([
      {
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        typeId: 'flowchart',
        input: {
          figure_type: 'flowchart',
          steps: [{ id: 'a b', label: '开始', next: [] }],
        },
      },
    ], [{ componentId: 'a_b', numeral: ' 10 ' }])
    expect(semantic.document.components[0]?.numeral).toBe('10')
  })

  it('fills, preserves and rejects numeral conflicts', () => {
    const withoutNumeral = compileOne('flowchart', {
      figure_type: 'flowchart',
      steps: [{ id: 'start', label: '开始', next: [] }],
    })
    const filled = assemble([withoutNumeral], [{ componentId: 'start', numeral: '10' }])
    expect(filled.document.components[0]?.numeral).toBe('10')

    const explicit = compileOne('flowchart', {
      figure_type: 'flowchart',
      numerals: { start: '10' },
      steps: [{ id: 'start', label: '开始', next: [] }],
    })
    const same = assemble([explicit], [
      { componentId: 'start', numeral: ' 10 ' },
      { componentId: 'start', numeral: '10' },
    ])
    expect(same.document.components[0]?.numeral).toBe('10')

    expect(() => assemble([explicit], [{ componentId: 'start', numeral: '12' }]))
      .toThrow(PdirCompileError)
    expect(() => assemble([withoutNumeral], [
      { componentId: 'start', numeral: '10' },
      { componentId: 'start', numeral: '11' },
    ])).toThrow(PdirCompileError)
    expect(() => assemble([withoutNumeral], [{ componentId: 'start', numeral: '  ' }]))
      .toThrow(PdirCompileError)

    const unmatched = assemble([withoutNumeral], [{ componentId: 'ghost', numeral: '10' }])
    expect(unmatched.document.components[0]?.numeral).toBeUndefined()
  })

  it('registers deduplicated view sources and rejects source conflicts', () => {
    const body = '<rect x="0" y="0" width="10" height="5"/>'
    const appearance = (figureId: FigureId, figureNumber: number): FigureTypeCompileResult =>
      compileOne('appearance_view', {
        appearance_views: {
          views: [{ name: '主视图', body, width_mm: 10, height_mm: 5 }],
        },
      }, figureId, figureNumber)

    const first = appearance('fig-1' as FigureId, 1)
    const second = appearance('fig-2' as FigureId, 2)
    const merged = assemble([first, second])
    expect(merged.document.sources).toHaveLength(1)
    const source = merged.document.sources[0]
    expect(source?.mediaType).toBe('image/svg+xml')
    expect(source?.ref.startsWith('data:image/svg+xml;base64,')).toBe(true)
    expect(source?.sha256).toMatch(/^[0-9a-f]{64}$/)

    const view = second.figure.views[0]
    if (view?.sourceContent === undefined) throw new Error('expected source')
    const viewSource = view.sourceContent
    expect(() => assemble([first, {
      ...second,
      figure: {
        ...second.figure,
        views: [{ ...view, sourceContent: { ...viewSource, sha256: '0'.repeat(64) } }],
      },
    }])).toThrow(PdirCompileError)
    expect(() => assemble([first, {
      ...second,
      figure: {
        ...second.figure,
        views: [{ ...view, sourceContent: { ...viewSource, mediaType: 'text/plain' } }],
      },
    }])).toThrow(PdirCompileError)
  })

  it('registers evidence and template payload sources', () => {
    const textSource: SourceContentRef = {
      ref: 'store/spec.txt',
      sha256: '1'.repeat(64),
      mediaType: 'text/plain',
    }
    const evidence: EvidenceRef = {
      source: 'specification',
      quote: '壳体',
      documentDigest: '2'.repeat(64),
      paragraph: '[0001]',
      sourceContent: textSource,
    }
    const base = compileOne('flowchart', FLOWCHART)
    const component = base.components[0] as Component
    const relation = base.relations[0]
    if (relation === undefined) throw new Error('expected relation')

    const componentEvidence = assemble([{
      ...base,
      components: [{ ...component, evidence: [evidence] }, ...base.components.slice(1)],
    }])
    expect(componentEvidence.document.sources).toEqual([textSource])

    const relationEvidence = assemble([{
      ...base,
      relations: [{ ...relation, evidence: [evidence] }],
    }])
    expect(relationEvidence.document.sources).toEqual([textSource])

    const template = compileOne('template', { template: 'simple_flowchart' })
    const templateSource: SourceContentRef = {
      ref: 'store/template.dot',
      sha256: '3'.repeat(64),
      mediaType: 'text/plain',
    }
    const payload: FigureTypePayloadFor<'template.generic'> = {
      version: 1,
      template: 'simple_flowchart',
      sourceContent: templateSource,
    }
    const withPayloadSource = assemble([{ ...template, figure: { ...template.figure, payload } }])
    expect(withPayloadSource.document.sources).toEqual([templateSource])
    expect(assemble([template]).document.sources).toEqual([])
  })
})

/** 读取显式标号的图型插件与各自的最小输入；标号键统一用未命中的 `probe`，词法校验先于组件对齐。 */
const NUMERAL_READING_PLUGINS: readonly { readonly typeId: string; readonly input: Record<string, JsonValue> }[] = [
  { typeId: 'software.flow', input: { steps: [{ id: 'start', label: '开始', next: [] }] } },
  { typeId: 'software.state', input: { states: [{ id: 'idle', label: '空闲' }], transitions: [] } },
  {
    typeId: 'system.block',
    input: {
      blocks: [{ id: 'input', label: '输入', type: 'input' }, { id: 'core', label: '处理' }],
      connections: [{ from: 'input', to: 'core' }],
    },
  },
  { typeId: 'system.hierarchy', input: { tree: [{ id: 'system', label: '系统', children: [{ id: 'board', label: '主板' }] }] } },
  {
    typeId: 'software.sequence',
    input: {
      sequence: {
        participants: [{ id: 'client', label: '客户端' }, { id: 'server', label: '服务端' }],
        messages: [{ from: 'client', to: 'server', label: '请求', kind: 'sync' }],
      },
    },
  },
  {
    typeId: 'electrical.circuit',
    input: { circuit: { components: [{ id: 'r1', kind: 'resistor', label: 'R1', col: 0, row: 0 }], connections: [] } },
  },
  {
    typeId: 'mechanical.section',
    input: { sections: { parts: [{ label: '1', outline: [[1, 1], [9, 1], [9, 9], [1, 9]] }] } },
  },
]

describe('PDIR 显式标号词法', () => {
  it('与旧生成通路共用词法：拒绝非法标号、归一全角、保留非数字标号', () => {
    for (const invalid of ['1.5', '1a', '100.5', '10000']) {
      expect(() => readExplicitNumerals({ numerals: { start: invalid } }, 'software.flow'), invalid)
        .toThrow(/numerals\["start"\]/)
    }
    expect(() => readExplicitNumerals({ numerals: { start: '  ' } }, 'software.flow')).toThrow(PdirCompileError)
    expect(readExplicitNumerals({ numerals: { start: '１０' } }, 'software.flow').get('start')).toBe('10')
    expect(readExplicitNumerals({ numerals: { start: 10 } }, 'software.flow').get('start')).toBe('10')
    expect(readExplicitNumerals({ numerals: { start: '9999' } }, 'software.flow').get('start')).toBe('9999')
    expect(readExplicitNumerals({ numerals: { start: 'A1' } }, 'software.flow').get('start')).toBe('A1')
  })

  it('读取显式标号的图型插件都拒绝非法标号，且不写入未归一的标号', () => {
    for (const plugin of NUMERAL_READING_PLUGINS) {
      for (const invalid of ['1.5', '1a', '100.5', '10000']) {
        expect(
          () => compileOne(plugin.typeId, { ...plugin.input, numerals: { probe: invalid } }),
          `${plugin.typeId} ${invalid}`,
        ).toThrow(/numerals\["probe"\]/)
      }
      const compiled = compileOne(plugin.typeId, { ...plugin.input, numerals: { probe: '１０' } })
      expect(compiled.components.every(component => component.numeral !== '１０'), plugin.typeId).toBe(true)
    }
  })

  it('命中组件 id 的全角标号归一为半角写入 PDIR', () => {
    const result = compileOne('software.flow', {
      steps: [{ id: 'start', label: '开始', next: [] }],
      numerals: { start: '１０' },
    })
    expect(result.components[0]?.numeral).toBe('10')
  })
})
